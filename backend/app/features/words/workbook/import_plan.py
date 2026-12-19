"""Resolve identities once, collect every error, and describe exact content changes."""

from collections import defaultdict
from hashlib import sha256

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.features.languages.catalog import learning_language, translation_language
from app.features.topics.constants import TOPIC_SLUG_MAX_LEN
from app.features.topics.model import Topic
from app.features.words.model import PartsOfSpeech, Word
from app.features.words.pronunciation import PRONUNCIATION_FIELDS, pronunciation_after_rename
from app.features.words.workbook.import_source import ENTRY_SEPARATORS, issue
from app.features.words.workbook.sync import SCALAR_FIELDS, canonical_json
from app.features.words.workbook.sync import content_state as base_content_state
from app.shared.text import normalize_term, slugify


def content_state(word: Word, target: str) -> dict:
    return {
        **base_content_state(word, target),
        **{name: getattr(word, name) for name in PRONUNCIATION_FIELDS},
    }


def import_words_query(language: str, ids: set[int] | list[int]):
    """Read the content used by preview and apply, including already cached collections."""
    return (
        select(Word)
        .where(Word.language == language, Word.id.in_(ids))
        .options(
            selectinload(Word.topics),
            selectinload(Word.translation_items),
            selectinload(Word.example_items),
        )
        .execution_options(populate_existing=True)
    )


def build_import_plan(
    db: Session, source: dict, *, mode: str, minimum_translations: int = 4, lock: bool = False
) -> dict:
    language = learning_language(db)
    # FOR UPDATE acquires locks but does not replace cached SQLAlchemy instances.
    topic_query = (
        select(Topic).where(Topic.language == language).execution_options(populate_existing=True)
    )
    word_query = (
        select(Word)
        .where(Word.language == language)
        .order_by(Word.id)
        .execution_options(populate_existing=True)
    )
    if lock:
        topic_query, word_query = topic_query.with_for_update(), word_query.with_for_update(of=Word)
    topics = {topic.id: topic for topic in db.scalars(topic_query).all()}
    words = {word.id: word for word in db.scalars(word_query).all()}
    requested_terms = {normalize_term(row["term"]) for row in source["rows"]}
    requested_ids = {row["word_id"] for row in source["rows"] if row["word_id"] is not None}
    # Unknown and foreign IDs are validation errors, never SQL parameters.
    requested_ids.intersection_update(words)
    requested_ids.update(
        word.id for word in words.values() if normalize_term(word.term) in requested_terms
    )
    if requested_ids:
        # Load content once for the relevant words, not every word for each incoming row.
        db.scalars(import_words_query(language, requested_ids)).all()
    plan = {
        "language": learning_language(db),
        "translation_language": translation_language(db),
        "mode": mode,
        "minimum_translations": minimum_translations,
        "workbook_sha256": source["sha256"],
        "errors": list(source["errors"]),
        "warnings": list(source["warnings"]),
        "topics": [],
        "entries": [],
        "summary": {
            "rows": len(source["rows"]),
            "created": 0,
            "updated": 0,
            "unchanged": 0,
            "topics_created": 0,
        },
    }
    context = source.get("language_context")
    if context is not None and context != {
        "language": learning_language(db),
        "translation_language": translation_language(db),
    }:
        plan["errors"].append(
            issue(
                "Workbook",
                0,
                "This workbook was exported for another learning or translation language. Switch to its languages before importing.",
            )
        )
    topic_names, new_topics = _plan_topics(source["topics"], topics, plan["errors"])
    by_term = defaultdict(list)
    for word in words.values():
        by_term[normalize_term(word.term)].append(word)
    entries = {}
    for row in source["rows"]:
        location = {"sheet": row["sheet"], "row": row["row"]}
        refs, row_errors = _resolve_topic_refs(row["topic_refs"], topics, topic_names, new_topics)
        word, before, incoming = _resolve_word(
            row, words, by_term, plan["translation_language"], row_errors
        )
        for message in row_errors:
            plan["errors"].append(issue(**location, message=message))
        if row_errors:
            continue
        key = (
            str(word.id)
            if word
            else "new:"
            + normalize_term(row["term"])
            + ":"
            + str(row["fields"].get("part_of_speech"))
        )
        if key not in entries:
            entries[key] = {
                "key": key,
                "word_id": word.id if word else None,
                "locations": [],
                "before": before,
                "incoming": {},
                "refs": set(),
                "term": row["term"],
            }
        entry = entries[key]
        entry["locations"].append(location)
        entry["refs"].update(refs)
        if word and mode == "add":
            incoming = {}  # Existing content and progress are protected in add-only mode.
        for name, value in incoming.items():
            if name in entry["incoming"] and entry["incoming"][name] != value:
                plan["errors"].append(
                    issue(
                        **location,
                        message=f"Conflicting {name} for shared word '{row['term']}'; edit its rows consistently",
                    )
                )
            entry["incoming"][name] = value
    available_pos = set(db.scalars(select(PartsOfSpeech.name)))
    planned_by_term = defaultdict(dict)
    for entry in entries.values():
        before = entry["before"]
        after = _content_after(before, entry.pop("incoming"), entry.pop("refs"))
        if before:
            before["topic_ids"] = sorted(str(tid) for tid in before["topic_ids"])
        location = entry["locations"][0]
        if before and any(int(ref) not in topics for ref in before["topic_ids"]):
            plan["errors"].append(
                issue(**location, message="Existing word has a topic outside the selected language")
            )
        if not before and not after["translations"]:
            plan["errors"].append(
                issue(**location, message="New words require at least one translation")
            )
        if after["part_of_speech"] and after["part_of_speech"] not in available_pos:
            plan["errors"].append(
                issue(**location, message="Unknown part of speech in this library")
            )
        if after["countability"] and after["part_of_speech"] != "noun":
            plan["errors"].append(
                issue(**location, message="Countability requires noun part of speech")
            )
        identity = (normalize_term(after["term"]), after["part_of_speech"])
        changed_identity = (
            not before or (normalize_term(before["term"]), before["part_of_speech"]) != identity
        )
        term, pos = identity
        planned = planned_by_term[term]
        if any(
            (changed_identity or other_changed)
            and (pos is None or other_pos is None or pos == other_pos)
            for other_pos, other_changed in planned.items()
        ):
            message = (
                "Two different Word IDs would end up with the same word/POS"
                if pos in planned
                else "Ambiguous spelling without a part of speech; specify the POS for each sense"
            )
            plan["errors"].append(issue(**location, message=message))
        planned[pos] = changed_identity
        collisions = [
            item.id
            for item in by_term.get(identity[0], [])
            if item.id != entry["word_id"]
            and (pos is None or item.part_of_speech is None or item.part_of_speech.name == pos)
        ]
        if collisions and changed_identity:
            plan["errors"].append(
                issue(**location, message=f"Word/POS conflicts with existing IDs {collisions}")
            )
        if len(after["translations"]) < minimum_translations:
            plan["warnings"].append(
                issue(
                    **location,
                    message=f"{after['term']}: {len(after['translations'])} translations; requested {minimum_translations}. Review meaning, do not add filler.",
                )
            )
        if len(after["examples"]) < 3:
            plan["warnings"].append(
                issue(**location, message=f"{after['term']}: fewer than 3 examples")
            )
        entry["after"] = after
        entry["action"] = "create" if not before else "unchanged" if before == after else "update"
        plan["summary"][
            {"create": "created", "update": "updated", "unchanged": "unchanged"}[entry["action"]]
        ] += 1
        plan["entries"].append(entry)
    # Only create declared topics actually referenced by a word.
    used = {
        ref[4:]
        for entry in plan["entries"]
        for ref in entry["after"]["topic_ids"]
        if ref.startswith("new:")
    }
    plan["topics"] = [new_topics[key] for key in sorted(used)]
    plan["summary"]["topics_created"] = len(plan["topics"])
    plan["topic_labels"] = {str(topic.id): topic.name for topic in topics.values()}
    plan["topic_labels"].update({"new:" + key: value["name"] for key, value in new_topics.items()})
    plan["plan_hash"] = sha256(canonical_json(plan)).hexdigest()
    return plan


def _plan_topics(declarations: list[dict], topics: dict[int, Topic], errors: list[dict]):
    topic_names = defaultdict(list)
    for topic in topics.values():
        topic_names[topic.name.casefold()].append(topic)
    new_topics = {}
    slugs = {topic.slug for topic in topics.values()}
    for item in declarations:
        if item["id"] is not None:
            if item["id"] not in topics or topics[item["id"]].deleted_at is not None:
                errors.append(issue(item["sheet"], item["row"], "Unknown or deleted Topic ID"))
            continue
        candidates = topic_names.get(item["name"].casefold(), [])
        if candidates:
            continue  # Existing topics are references, never renamed or reparented by imports.
        slug = slugify(item["name"], max_len=TOPIC_SLUG_MAX_LEN)
        if not slug or slug in slugs or item["name"].casefold() in new_topics:
            errors.append(
                issue(
                    item["sheet"],
                    item["row"],
                    "Duplicate or conflicting topic name; use a unique name",
                )
            )
            continue
        parent = item["parent_topic_id"]
        if parent is not None and (parent not in topics or topics[parent].deleted_at is not None):
            errors.append(
                issue(item["sheet"], item["row"], "New topic requires an existing active Parent ID")
            )
            continue
        new = {
            "name": item["name"],
            "slug": slug,
            "parent_topic_id": parent,
            "description": item["description"],
        }
        new_topics[item["name"].casefold()] = new
        slugs.add(slug)
    return topic_names, new_topics


def _resolve_topic_refs(
    topic_refs: list[str], topics: dict[int, Topic], topic_names: dict, new_topics: dict
):
    refs = []
    row_errors = []
    for ref in topic_refs:
        if ref.startswith("id:"):
            try:
                if not ref[3:].isdecimal():
                    raise ValueError()
                topic_id = int(ref[3:])
                topic = topics.get(topic_id)
                if not topic or topic.deleted_at is not None:
                    raise ValueError()
                refs.append(str(topic_id))
            except ValueError:
                row_errors.append("Unknown or deleted topic: " + ref[3:])
        else:
            name = ref[5:]
            candidates = topic_names.get(name.casefold(), [])
            if len(candidates) == 1 and candidates[0].deleted_at is None:
                refs.append(str(candidates[0].id))
            elif name.casefold() in new_topics:
                refs.append("new:" + name.casefold())
            else:
                row_errors.append(
                    "Unknown, deleted or ambiguous topic: "
                    + name
                    + "; add new topics to the Topics sheet"
                )
    return refs, row_errors


def _resolve_word(
    row: dict, words: dict[int, Word], by_term: dict, target: str, row_errors: list[str]
):
    word = words.get(row["word_id"]) if row["word_id"] is not None else None
    if row["word_id"] is not None:
        if word is None or word.deleted_at is not None:
            row_errors.append("Unknown or deleted Word ID")
    else:
        matches = by_term.get(normalize_term(row["term"]), [])
        pos = row["fields"].get("part_of_speech")
        matches = [
            item
            for item in matches
            if pos is None or (item.part_of_speech and item.part_of_speech.name == pos)
        ]
        if len(matches) > 1 or (matches and matches[0].deleted_at is not None):
            row_errors.append(
                "Ambiguous or deleted matching word; supply its exported Word ID or restore it first"
            )
        elif matches:
            word = matches[0]
    before = content_state(word, target) if word else None
    incoming = {"term": row["term"], **row["fields"]}
    if before:
        # The export may contain a literal semicolon or an embedded newline.
        # An unedited cell must keep its existing entry boundaries.
        for name, raw in row.get("original_cells", {}).items():
            if ENTRY_SEPARATORS[name].join(before[name]) == raw:
                incoming[name] = before[name]
        if row["word_id"] is None and any(
            incoming[name] != before[name]
            for name in ("translations", "definition")
            if name in incoming
        ):
            row_errors.append(
                "Existing word has different content; supply its Word ID to confirm this update"
            )
    return word, before, incoming


def _content_after(before: dict | None, incoming: dict, refs: set[str]) -> dict:
    if before:
        after = {**before, **incoming, **pronunciation_after_rename(before, incoming)}
        if (
            before["part_of_speech"] != after["part_of_speech"]
            and after["part_of_speech"] != "noun"
            and "countability" not in incoming
        ):
            after["countability"] = None
    else:
        after = {
            **dict.fromkeys((*SCALAR_FIELDS, *PRONUNCIATION_FIELDS)),
            "translations": [],
            "examples": [],
            "part_of_speech": None,
            "topic_ids": [],
            **incoming,
        }
    after["topic_ids"] = sorted(refs | {str(tid) for tid in after["topic_ids"]})
    return after
