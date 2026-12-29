from __future__ import annotations

from sqlalchemy import func, select

from app.features.languages.catalog import learning_language
from app.features.words.enrichment import EXAMPLE_TARGET_COUNT
from app.features.words.model import Word, word_topics
from app.features.words.repository_queries import readable_example_count, with_word_details


def _topic_words_stmt(db, subtree_topic_ids: list[int], needs_examples_only: bool):
    stmt = (
        select(Word)
        .select_from(Word)
        .join(word_topics, word_topics.c.word_id == Word.id)
        .where(Word.deleted_at.is_(None), Word.language == learning_language(db))
        .where(word_topics.c.topic_id.in_(subtree_topic_ids))
    )
    if needs_examples_only:
        stmt = stmt.where(readable_example_count() < EXAMPLE_TARGET_COUNT)
    return stmt


def load_topic_words(
    db,
    subtree_topic_ids: list[int],
    *,
    page: int,
    page_size: int,
    needs_examples_only: bool = False,
) -> tuple[int, list[Word]]:
    words = _topic_words_stmt(db, subtree_topic_ids, needs_examples_only)
    total = db.scalar(words.with_only_columns(func.count(func.distinct(Word.id)))) or 0
    offset = (page - 1) * page_size
    if offset >= total:
        return total, []
    stmt = words.distinct().order_by(Word.term.asc(), Word.id.asc()).offset(offset).limit(page_size)
    return total, list(db.scalars(with_word_details(stmt)).all())


def load_import_words(db, subtree_topic_ids: list[int], word_ids: list[int]) -> dict[int, Word]:
    if not word_ids:
        return {}
    stmt = (
        _topic_words_stmt(db, subtree_topic_ids, needs_examples_only=False)
        .where(Word.id.in_(word_ids))
        .distinct()
        .execution_options(populate_existing=True)
    )
    return {word.id: word for word in db.scalars(with_word_details(stmt)).all()}
