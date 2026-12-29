from __future__ import annotations

import random
from collections import defaultdict, deque
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select, union_all
from sqlalchemy.orm import lazyload, load_only, selectinload

from app.features.languages.catalog import learning_language
from app.features.preferences.schemas import WordMixPreferences
from app.features.smart_review.model import StudyQueue, StudyQueueItem
from app.features.topics.model import Topic
from app.features.words.constants import PROGRESS_SOURCE_SMART_REVIEW
from app.features.words.model import Word, word_topics
from app.features.words.progress import WordProgressEvent


def configured_candidates_stmt(db, preferences: WordMixPreferences, excluded: set[int]):
    levels = [*preferences.levels, *([2] if 3 in preferences.levels else [])]
    stmt = select(Word).where(
        Word.language == learning_language(db), Word.is_active.is_(True),
        Word.deleted_at.is_(None), Word.knowledge_level.in_(levels),
    )
    if preferences.cefr_levels:
        stmt = stmt.where(Word.cefr_level.in_(preferences.cefr_levels))
    if excluded:
        stmt = stmt.where(Word.id.not_in(excluded))
    return stmt


def _balanced_ids(rows, size: int) -> list[int]:
    # Keep the first-seen order of the shuffled buckets. Small topics can
    # run out without imposing a hard cap on the remaining topics.
    buckets = defaultdict(deque)
    for word_id, topic_id in rows:
        buckets[topic_id].append(word_id)
    selected = []
    while buckets and len(selected) < size:
        for topic_id in list(buckets):
            selected.append(buckets[topic_id].popleft())
            if not buckets[topic_id]:
                del buckets[topic_id]
            if len(selected) == size:
                break
    return selected


def pick_configured_words(db, preferences: WordMixPreferences, *, excluded_ids: set[int] | None = None) -> list[Word]:
    if excluded_ids is None:
        excluded_ids = cooldown_word_ids(db, cooldown_days=preferences.cooldown_days)
    candidates = configured_candidates_stmt(db, preferences, excluded_ids)
    if not preferences.balance_topics:
        stmt = candidates.order_by(func.random()).limit(preferences.size)
    else:
        # Group before shuffling so a multi-topic word gets one chance, in
        # its lowest-ID bucket. The outer join also keeps untagged words.
        buckets = (
            candidates.with_only_columns(Word.id, func.min(word_topics.c.topic_id))
            .outerjoin(word_topics, Word.id == word_topics.c.word_id)
            .group_by(Word.id)
            .order_by(func.random())
        )
        selected = _balanced_ids(db.execute(buckets), preferences.size)
        if not selected:
            return []
        stmt = candidates.where(Word.id.in_(selected))
    return list(db.scalars(stmt.options(*_candidate_loaders())))


def has_configured_candidates(db, preferences: WordMixPreferences) -> bool:
    excluded = cooldown_word_ids(db, cooldown_days=preferences.cooldown_days)
    stmt = configured_candidates_stmt(db, preferences, excluded)
    return db.scalar(stmt.with_only_columns(Word.id).limit(1)) is not None


def cooldown_word_ids(db, *, cooldown_days: int) -> set[int]:
    if cooldown_days <= 0:
        return set()
    cutoff = datetime.now(UTC) - timedelta(days=cooldown_days)
    return set(recent_mix_reviews(db, cutoff))


def recent_mix_reviews(db, cutoff: datetime, *, all_languages: bool = False) -> dict[int, datetime]:
    completed = select(StudyQueueItem.word_id.label("word_id"), StudyQueueItem.completed_at.label("reviewed_at")).where(
        StudyQueueItem.is_completed.is_(True), StudyQueueItem.completed_at >= cutoff,
    )
    # An offline mix has no server queue item. Its synced ratings carry the
    # original review time, so they still participate in the shared cooldown.
    ratings = select(WordProgressEvent.word_id.label("word_id"), WordProgressEvent.created_at.label("reviewed_at")).where(
        WordProgressEvent.source == PROGRESS_SOURCE_SMART_REVIEW, WordProgressEvent.created_at >= cutoff,
    )
    if not all_languages:
        language = learning_language(db)
        completed = completed.join(StudyQueue, StudyQueueItem.queue_id == StudyQueue.id).where(StudyQueue.language == language)
        ratings = ratings.join(Word, Word.id == WordProgressEvent.word_id).where(Word.language == language)
    history = union_all(completed, ratings).subquery()
    return {word_id: reviewed_at for word_id, reviewed_at in db.execute(
        select(history.c.word_id, func.max(history.c.reviewed_at)).group_by(history.c.word_id)
    )}


def pick_for_level(
    db,
    *,
    level: int,
    needed: int,
    excluded_ids: set[int],
    topic_counts: dict[int, int],
    max_per_topic: int,
    cefr_weights: dict[str, int] | None = None,
) -> list:
    if needed <= 0:
        return []
    candidates = _list_smart_review_candidates(db, level=level, excluded_ids=excluded_ids, needed=needed)
    random.shuffle(candidates)

    if cefr_weights:
        # Sort candidates so higher-weighted CEFR levels come first (soft preference)
        def cefr_priority(word):
            return -(cefr_weights.get(word.cefr_level or "", 0))
        candidates.sort(key=cefr_priority)

    picked: list = []
    for word in candidates:
        if len(picked) >= needed:
            break
        first_topic_id = min((topic.id for topic in word.topics), default=0)
        if topic_counts[first_topic_id] >= max_per_topic:
            continue
        picked.append(word)
        topic_counts[first_topic_id] += 1
    return picked


def pick_for_level_retry_excluded(
    db,
    *,
    level: int,
    needed: int,
    excluded_ids: set[int],
    topic_counts: dict[int, int],
    max_per_topic: int,
    cefr_weights: dict[str, int] | None = None,
) -> list:
    picked = pick_for_level(
        db,
        level=level,
        needed=needed,
        excluded_ids=excluded_ids,
        topic_counts=topic_counts,
        max_per_topic=max_per_topic,
        cefr_weights=cefr_weights,
    )
    shortfall = needed - len(picked)
    if shortfall > 0:
        picked += pick_for_level(
            db,
            level=level,
            needed=shortfall,
            excluded_ids=excluded_ids | {word.id for word in picked},
            topic_counts=topic_counts,
            max_per_topic=max_per_topic,
            cefr_weights=cefr_weights,
        )
    return picked


def has_any_candidates(db, *, level_buckets: dict[int, int], excluded_ids: set[int]) -> bool:
    for level, needed in level_buckets.items():
        if needed <= 0:
            continue
        if _has_smart_review_candidate(db, level=level, excluded_ids=excluded_ids):
            return True
    return False


def empty_topic_counts() -> dict[int, int]:
    return defaultdict(int)


def _candidate_loaders():
    # Selection needs identities, CEFR priority and topic buckets, not every
    # candidate's definitions/notes/JSON content. Full details are loaded only
    # for the selected queue by the response loader.
    return (
        load_only(Word.id, Word.cefr_level),
        lazyload(Word.part_of_speech),
        selectinload(Word.topics).load_only(Topic.id),
    )


def _list_smart_review_candidates(db, *, level: int, excluded_ids: set[int], needed: int = 50) -> list[Word]:
    stmt = (
        select(Word)
        .where(Word.language == learning_language(db))
        .options(*_candidate_loaders())
        .where(Word.is_active.is_(True))
        .where(Word.deleted_at.is_(None))
        .order_by(func.random())
        .limit(needed * 5)
    )
    stmt = stmt.where(Word.knowledge_level == level)
    if excluded_ids:
        stmt = stmt.where(Word.id.not_in(excluded_ids))
    return list(db.scalars(stmt).all())


def _has_smart_review_candidate(db, *, level: int, excluded_ids: set[int]) -> bool:
    stmt = (
        select(Word.id)
        .where(Word.language == learning_language(db))
        .where(Word.is_active.is_(True))
        .where(Word.deleted_at.is_(None))
        .limit(1)
    )
    stmt = stmt.where(Word.knowledge_level == level)
    if excluded_ids:
        stmt = stmt.where(Word.id.not_in(excluded_ids))
    return db.scalar(stmt) is not None
