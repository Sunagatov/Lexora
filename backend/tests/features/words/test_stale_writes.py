"""Changes from another request must survive a previously loaded ORM object."""
import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.features.topics.model import Topic
from app.features.words.model import Word
from app.features.words.progress import WordProgressEvent
from app.features.words.repository import bulk_update_words, get_word_by_id, update_word
from app.features.words.schemas import WordUpdate


def seed(engine):
    with Session(engine) as db:
        word = Word(term="fixture", language="en", knowledge_level=1,
                    topics=[Topic(name="fixture", slug="fixture")])
        db.add(word)
        db.commit()
        return word.id


def test_partial_english_explanation_edits_preserve_another_devices_change(concurrency_engine):
    engine = concurrency_engine
    word_id = seed(engine)
    with Session(engine) as first, Session(engine) as second:
        left = get_word_by_id(first, word_id)
        right = get_word_by_id(second, word_id)
        update_word(first, left, WordUpdate(translation_language="en", definition="New definition"))
        update_word(second, right, WordUpdate(translation_language="en", notes="New notes"))
    with Session(engine) as db:
        assert db.get(Word, word_id).explanation_groups["en"] == {
            "definition": "New definition", "notes": "New notes",
        }


@pytest.mark.parametrize("batch", [False, True])
def test_rating_history_starts_from_the_last_committed_level(concurrency_engine, batch):
    engine = concurrency_engine
    word_id = seed(engine)
    with Session(engine) as first, Session(engine) as second:
        left = get_word_by_id(first, word_id)
        right = get_word_by_id(second, word_id)
        update_word(first, left, WordUpdate(knowledge_level=4))
        if batch:
            bulk_update_words(second, [word_id], knowledge_level=5)
        else:
            update_word(second, right, WordUpdate(knowledge_level=5))
    with Session(engine) as db:
        events = list(db.scalars(select(WordProgressEvent).order_by(WordProgressEvent.id)))
        assert [(event.old_level, event.new_level) for event in events] == [(1, 4), (4, 5)]
