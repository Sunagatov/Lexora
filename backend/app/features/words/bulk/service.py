from __future__ import annotations

from typing import cast

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.features.languages.catalog import learning_language, translation_language
from app.features.topics.api import (
    create_topic_draft,
    find_active_topic_by_exact_name,
    find_active_topic_by_slug,
    find_deleted_topic_by_exact_name,
    find_deleted_topic_by_slug,
)
from app.features.topics.constants import TOPIC_SLUG_MAX_LEN
from app.features.topics.exceptions import (
    InvalidTopicNameError,
    TopicNameConflictError,
    TopicSlugConflictError,
)
from app.features.words.api import existing_normalized_terms
from app.features.words.bulk.exceptions import (
    BulkInvalidTopicNameError,
    BulkSlugConflictError,
    BulkTopicInTrashError,
)
from app.features.words.domain import lock_word_identities
from app.features.words.model import Word, WordVerbForm
from app.features.words.multivalue import sync_word_multivalue_fields
from app.features.words.repository import _resolve_pos_id
from app.features.words.schemas import BulkImportResponse, WordBulkCreate
from app.shared.text import normalize_term, slugify


def _resolve_topic_for_bulk_import(db: Session, topic_name: str):
    topic_slug = slugify(topic_name, max_len=TOPIC_SLUG_MAX_LEN)
    if not topic_slug:
        raise BulkInvalidTopicNameError(topic_name)

    topic = find_active_topic_by_exact_name(db, topic_name)
    if topic is None:
        topic = find_active_topic_by_slug(db, topic_slug)
    if topic is not None:
        return topic

    deleted = find_deleted_topic_by_exact_name(db, topic_name)
    if deleted is None:
        deleted = find_deleted_topic_by_slug(db, topic_slug)
    if deleted is not None:
        raise BulkTopicInTrashError(str(deleted.name))

    try:
        return create_topic_draft(db, name=topic_name)
    except InvalidTopicNameError:
        raise BulkInvalidTopicNameError(topic_name)
    except (TopicSlugConflictError, TopicNameConflictError) as e:
        raise BulkSlugConflictError(e.detail)


def _build_bulk_word(topic, payload_word, pos_id: int | None) -> Word:
    word = Word(
        term=payload_word.term,
        language=getattr(payload_word, "language", "en"),
        transliteration=payload_word.transliteration,
        definition=payload_word.definition if payload_word.translation_language == "ru" else None,
        explanation_groups={"en": {"definition": payload_word.definition, "notes": payload_word.notes}} if payload_word.translation_language == "en" else None,
        pronunciation_ipa=getattr(payload_word, "pronunciation_ipa", None),
        part_of_speech_id=pos_id,
        cefr_level=payload_word.cefr_level,
        register=payload_word.register,
        countability=payload_word.countability,
        frequency_rank=payload_word.frequency_rank,
        knowledge_level=payload_word.knowledge_level,
        pattern=payload_word.pattern,
        notes=payload_word.notes if payload_word.translation_language == "ru" else None,
        is_active=True,
        source="import",
        topics=[topic],
    )
    if payload_word.verb_form:
        vf = payload_word.verb_form
        word.verb_form = WordVerbForm(
            past_simple=vf.past_simple,
            past_participle=vf.past_participle,
            present_participle=vf.present_participle,
            third_person=vf.third_person,
        )
    sync_word_multivalue_fields(
        word,
        None,
        payload_word.translation_entries,
        None,
        payload_word.example_entries,
    )
    for item in word.translation_items:
        item.language = payload_word.translation_language
    return word


def bulk_import(db: Session, payload: WordBulkCreate) -> BulkImportResponse:
    try:
        words = []
        for item in payload.words:
            if "language" in item.model_fields_set and item.language != learning_language(db):
                raise HTTPException(400, "All imported words must match the selected learning language")
            target = item.translation_language if "translation_language" in item.model_fields_set else translation_language(db)
            words.append(item.model_copy(update={"language": learning_language(db), "translation_language": target}))
        lock_word_identities(db)
        topic = _resolve_topic_for_bulk_import(db, payload.topic_name)
        topic_id = cast(int, cast(object, topic.id))
        topic_name = cast(str, cast(object, topic.name))
        existing_by_identity = {}
        pos_ids = {None: None}
        added_spellings = set()

        added_terms: list[str] = []
        skipped_terms: list[str] = []
        for w in words:
            if w.part_of_speech not in pos_ids:
                pos_ids[w.part_of_speech] = _resolve_pos_id(db, w.part_of_speech)
            pos_id = pos_ids[w.part_of_speech]
            identity = (w.language, pos_id)
            if identity not in existing_by_identity:
                existing_by_identity[identity] = existing_normalized_terms(db, [topic_id], identity=identity if identity[1] is not None else None)
            existing = existing_by_identity[identity]
            norm = normalize_term(w.term)
            # Unclassified input must also check classified words added after the cache was built.
            if norm in existing or (pos_id is None and norm in added_spellings):
                skipped_terms.append(w.term)
                continue
            word = _build_bulk_word(topic, w, pos_id)
            db.add(word)
            existing.add(norm)
            added_spellings.add(norm)
            added_terms.append(w.term)

        db.commit()
        return BulkImportResponse(
            topic_id=topic_id,
            topic_name=topic_name,
            added=len(added_terms),
            skipped=len(skipped_terms),
            added_terms=added_terms,
            skipped_terms=skipped_terms,
        )
    except Exception:
        db.rollback()
        raise
