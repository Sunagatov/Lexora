from datetime import UTC, datetime

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.features.topics.model import Topic
from app.features.words.model import PartsOfSpeech, Word, WordExample, WordTranslation
from app.features.words.repository import get_all_words, get_word_knowledge_summary
from app.features.words.router import router
from app.shared.db import Base
from app.shared.deps import get_db


@pytest.fixture
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with Session(engine) as session:
        yield session
    engine.dispose()


def test_weak_a1_sort_happens_before_pagination(db):
    # Insertion and alphabetical order deliberately disagree with learning order.
    words = [Word(term=f"a-{i:03}", knowledge_level=4, cefr_level="A1") for i in range(55)]
    words += [Word(term=f"b-{i:03}", knowledge_level=1, cefr_level="A2") for i in range(55)]
    words += [Word(term=f"z-{i:03}", knowledge_level=1, cefr_level="A1") for i in range(55)]
    db.add_all(words)
    db.commit()
    first, total = get_all_words(db, sort="level-asc", page=1, page_size=50)
    second, _ = get_all_words(db, sort="level-asc", page=2, page_size=50)
    assert total == 165
    assert [w.term for w in first] == [f"z-{i:03}" for i in range(50)]
    assert [w.term for w in second[:5]] == [f"z-{i:03}" for i in range(50, 55)]
    assert all(w.cefr_level == "A2" and w.knowledge_level == 1 for w in second[5:])
    assert not ({w.id for w in first} & {w.id for w in second})


def test_topic_sort_counts_multitopic_words_once_and_keeps_parked_last(db):
    parent = Topic(name="Parent", slug="parent")
    child = Topic(name="Child", slug="child", parent_topic=parent)
    db.add_all([parent, child])
    db.flush()
    db.add_all([
        Word(term="parked", knowledge_level=5, topics=[parent, child]),
        Word(term="weak", knowledge_level=1, topics=[child]),
        Word(term="strong", knowledge_level=4, topics=[parent, child]),
    ])
    db.commit()
    words, total = get_all_words(db, topic_id=parent.id, sort="level-desc", page=1, page_size=50)
    assert total == 3
    assert [w.term for w in words] == ["strong", "weak", "parked"]


def test_library_summary_includes_unassigned_and_unrated_but_not_deleted(db):
    topic = Topic(name="Topic", slug="topic")
    db.add(topic)
    db.flush()
    db.add_all([
        Word(term="weak", knowledge_level=1, topics=[topic]),
        Word(term="strong", knowledge_level=4),
        Word(term="parked", knowledge_level=5),
        Word(term="unrated", knowledge_level=3),
        Word(term="deleted", knowledge_level=4, deleted_at=datetime.now(UTC)),
    ])
    db.commit()
    unrated = db.query(Word).filter_by(term="unrated").one()
    unrated.knowledge_level = None
    db.commit()
    assert get_word_knowledge_summary(db) == {0: 1, 1: 1, 4: 1, 5: 1}


def test_search_finds_translations_and_examples_without_duplicate_rows(db):
    word = Word(term="run", knowledge_level=1)
    word.translation_items = [WordTranslation(position=0, value="бежать")]
    word.example_items = [WordExample(position=0, value="I run before breakfast.")]
    db.add(word)
    db.commit()
    for search in ("бежать", "breakfast"):
        words, total = get_all_words(db, search=search, sort="level-asc", page=1, page_size=50)
        assert total == 1
        assert words[0].term == "run"


def test_summary_route_and_sort_validation(db):
    db.add(Word(term="word", knowledge_level=4))
    db.commit()
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    with TestClient(app) as client:
        response = client.get("/api/words/summary")
        assert response.status_code == 200
        assert response.json() == {"total": 1, "scope_total": 1, "level_counts": {"4": 1}}
        assert client.get("/api/words?sort=unknown").status_code == 422
        response = client.get("/api/words?sort=level-asc&page_size=50")
        assert response.status_code == 200
        assert response.json()["page_size"] == 50
        response = client.get("/api/words?page_size=200")
        assert response.status_code == 200
        assert response.json()["page_size"] == 200
        assert client.get("/api/words?page_size=201").status_code == 422
        assert client.get("/api/words").json()["page_size"] == 50


def test_summary_route_reflects_filters_in_scope_total(db):
    db.add_all([
        Word(term="weak-a1", knowledge_level=1, cefr_level="A1"),
        Word(term="okay-a1", knowledge_level=3, cefr_level="A1"),
        Word(term="strong-a1", knowledge_level=4, cefr_level="A1"),
        Word(term="weak-a2", knowledge_level=1, cefr_level="A2"),
    ])
    db.commit()
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    with TestClient(app) as client:
        response = client.get("/api/words/summary?cefr=A1")
        assert response.status_code == 200
        assert response.json() == {
            "total": 3,
            "scope_total": 3,
            "level_counts": {"1": 1, "3": 1, "4": 1},
        }
        response = client.get("/api/words/summary?cefr=A1&level=1")
        assert response.status_code == 200
        assert response.json() == {
            "total": 1,
            "scope_total": 1,
            "level_counts": {"1": 1},
        }


@pytest.mark.parametrize("filters,expected", [
    ({"cefr": "A1"}, 3),
    ({"cefr": "A1", "favorites_only": "true"}, 2),
    ({"cefr_levels": ["A1", "A2"], "levels": [1, 3]}, 3),
    ({"cefr": "A1", "pos": "noun", "level": 4}, 1),
    ({"search": "бежать"}, 1),
    ({"cefr": "C2"}, 0),
])
@pytest.mark.parametrize("single_topic", [True, False])
def test_filtered_summary_matches_list_across_pages_and_topic_subtrees(db, filters, expected, single_topic):
    parent = Topic(name="Parent", slug="parent")
    child = Topic(name="Child", slug="child", parent_topic=parent)
    noun = PartsOfSpeech(name="noun")
    db.add_all([parent, child, noun])
    db.flush()
    strong = Word(term="strong", knowledge_level=4, cefr_level="A1", topics=[parent, child],
                  part_of_speech=noun, is_favorite=True)
    strong.translation_items = [WordTranslation(position=0, value="бежать")]
    db.add_all([
        strong,
        Word(term="weak", knowledge_level=1, cefr_level="A1", topics=[child], is_favorite=True),
        Word(term="okay", knowledge_level=3, cefr_level="A1", topics=[parent]),
        Word(term="other-level", knowledge_level=1, cefr_level="A2", topics=[child]),
        Word(term="unrelated", knowledge_level=4, cefr_level="A1"),
        Word(term="deleted", knowledge_level=4, cefr_level="A1", topics=[parent], deleted_at=datetime.now(UTC)),
    ])
    db.commit()
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    topics = {"topic_id": parent.id} if single_topic else {"topic_ids": [parent.id, child.id]}
    params = {**filters, **topics}
    with TestClient(app) as client:
        summary = client.get("/api/words/summary", params=params)
        page = client.get("/api/words", params={**params, "page_size": 1})
        assert summary.status_code == page.status_code == 200
        counts = summary.json()["level_counts"]
        assert summary.json()["total"] == summary.json()["scope_total"] == page.json()["total"] == expected
        assert sum(counts.values()) == expected


def test_combines_or_within_groups_and_between_groups_with_topic_subtrees(db):
    parent = Topic(name="Parent", slug="parent")
    child = Topic(name="Child", slug="child", parent_topic=parent)
    other = Topic(name="Other", slug="other")
    noun, verb = PartsOfSpeech(name="noun"), PartsOfSpeech(name="verb")
    db.add_all([parent, child, other, noun, verb])
    db.flush()
    db.add_all([
        Word(term="weak-a1", knowledge_level=1, cefr_level="A1", part_of_speech=noun, topics=[parent, child]),
        Word(term="basic-a2", knowledge_level=3, cefr_level="A2", part_of_speech=verb, topics=[child]),
        Word(term="strong-a1", knowledge_level=4, cefr_level="A1", part_of_speech=noun, topics=[child]),
        Word(term="weak-b1", knowledge_level=1, cefr_level="B1", part_of_speech=noun, topics=[parent]),
        Word(term="unrelated", knowledge_level=1, cefr_level="A1", part_of_speech=noun, topics=[other]),
    ])
    db.commit()
    words, total = get_all_words(db, levels=[1, 3], cefr_levels=["A1", "A2"], positions=["noun", "verb"],
                                 topic_ids=[parent.id, child.id], sort="level-asc", then_sort="cefr-asc", page=1, page_size=50)
    assert total == 2
    assert [word.term for word in words] == ["weak-a1", "basic-a2"]
    words, total = get_all_words(db, topic_id=other.id, topic_ids=[parent.id], page=1, page_size=50)
    assert words == [] and total == 0


def test_primary_and_secondary_sorts_can_be_reordered_and_reversed(db):
    db.add_all([
        Word(term="alpha", knowledge_level=4, cefr_level="A1"),
        Word(term="bravo", knowledge_level=1, cefr_level="A2"),
        Word(term="zulu", knowledge_level=1, cefr_level="A1"),
        Word(term="charlie", knowledge_level=3, cefr_level="A1"),
    ])
    db.commit()
    def terms(primary, secondary):
        words, _ = get_all_words(db, sort=primary, then_sort=secondary, page=1, page_size=50)
        return [word.term for word in words]
    assert terms("level-asc", "cefr-asc") == ["zulu", "bravo", "charlie", "alpha"]
    assert terms("cefr-asc", "level-asc") == ["zulu", "charlie", "alpha", "bravo"]
    assert terms("level-asc", "cefr-desc") == ["bravo", "zulu", "charlie", "alpha"]
    assert terms("level-asc", "none") == ["bravo", "zulu", "charlie", "alpha"]


def test_repeated_filter_parameters_are_validated_by_the_api(db):
    db.add_all([Word(term="weak", knowledge_level=1, cefr_level="A1"), Word(term="basic", knowledge_level=3, cefr_level="A2")])
    db.commit()
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    with TestClient(app) as client:
        response = client.get("/api/words?levels=1&levels=2&cefr_levels=A1&cefr_levels=A2&sort=level-asc&then_sort=cefr-asc")
        assert response.status_code == 200
        assert response.json()["total"] == 2
        for query in ("level=2", "levels=2", "levels=2&levels=3"):
            legacy = client.get("/api/words?" + query)
            assert legacy.status_code == 200
            assert legacy.json()["total"] == 1
            assert legacy.json()["words"][0]["knowledge_level"] == 3
        for invalid in ("levels=6", "cefr_levels=D1", "positions=invalid", "topic_ids=0", "then_sort=invalid"):
            assert client.get("/api/words?" + invalid).status_code == 422


def test_complete_requires_readable_examples(db):
    word = Word(
        term="run",
        definition="Move quickly",
        part_of_speech=PartsOfSpeech(name="verb"),
        translation_items=[WordTranslation(position=0, value="бежать")],
        example_items=[WordExample(position=0, value=" \t\n ")],
    )
    db.add(word)
    db.commit()
    assert get_all_words(db, completeness="complete") == []
    assert get_all_words(db, completeness="incomplete") == [word]
    word.example_items.append(WordExample(position=1, value="I run."))
    db.commit()
    assert get_all_words(db, completeness="complete") == [word]


@pytest.mark.parametrize("resource", ["words", "topics", "topic_words"])
def test_pages_beyond_the_library_return_empty_results_without_overflow(db, resource):
    from app.features.words.ai_curation.service import list_topics_page
    from app.features.words.ai_word_queries import load_topic_words

    topic = Topic(name="Places", slug="places")
    db.add(Word(term="park", topics=[topic]))
    db.commit()
    page = 10**18
    if resource == "words":
        assert get_all_words(db, page=page, page_size=200) == ([], 1)
    elif resource == "topics":
        result = list_topics_page(db, page=page, page_size=200)
        assert result.items == []
        assert result.pagination.total_items == 1
    else:
        assert load_topic_words(db, [topic.id], page=page, page_size=200) == (1, [])


def test_curation_topic_count_matches_export_despite_stale_cross_library_link(db):
    from app.features.words.ai_curation.service import list_topics_page
    from app.features.words.ai_word_queries import load_topic_words

    topic = Topic(name="Places", slug="places")
    db.add_all([Word(term="park", topics=[topic]), Word(term="parque", language="es", topics=[topic])])
    db.commit()
    entry, = list_topics_page(db, page=1, page_size=50).items
    total, words = load_topic_words(db, [topic.id], page=1, page_size=50)
    assert entry.word_count == total == 1
    assert [word.term for word in words] == ["park"]


def test_stale_foreign_topic_does_not_satisfy_bulk_membership(db):
    from app.features.words.exceptions import WordRequiresTopicError
    from app.features.words.repository import bulk_update_words

    topic = Topic(name="Places", slug="places")
    word = Word(term="park", topics=[topic, Topic(name="Lugares", slug="lugares", language="es")])
    db.add(word)
    db.commit()
    with pytest.raises(WordRequiresTopicError):
        bulk_update_words(db, [word.id], remove_topic_ids=[topic.id])


def test_sequence_page_uses_one_filtered_order_and_hydrates_only_visible_words(db):
    from sqlalchemy import event

    topic = Topic(name="Test", slug="test")
    db.add_all([Word(term=term, topics=[topic]) for term in ["boat", "apple", "cat"]])
    db.add(Word(term="excluded"))
    db.commit()
    url = f"/api/words?topic_id={topic.id}&page_size=2&include_sequence=true&sort=term-desc"
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    queries = []

    @event.listens_for(db.get_bind(), "before_cursor_execute")
    def collect(conn, cursor, statement, parameters, context, executemany):
        queries.append(statement.lower())

    with TestClient(app) as client:
        data = client.get(url).json()
        assert data["total"] == 3
        assert [w["term"] for w in data["words"]] == ["cat", "boat"]
        assert [w["id"] for w in data["words"]] == data["ordered_ids"][:2]
        assert sum("with recursive" in q for q in queries) == 1
        assert sum("order by lower(words.term)" in q for q in queries) == 1
        beyond = client.get(url + "&page=3").json()
        assert beyond["total"] == 3 and beyond["words"] == []
        assert beyond["ordered_ids"] == data["ordered_ids"]


def test_rating_reads_examples_once_and_trash_never_loads_them(db):
    from sqlalchemy import event

    word = Word(term="patient", example_items=[WordExample(position=0, value="Patient")])
    db.add(word)
    db.commit()
    url = f"/api/words/{word.id}"
    db.expunge_all()
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_db] = lambda: db
    queries = []

    @event.listens_for(db.get_bind(), "before_cursor_execute")
    def collect(conn, cursor, statement, parameters, context, executemany):
        if "from word_examples" in statement.lower():
            queries.append(statement)

    with TestClient(app) as client:
        response = client.put(url, json={"knowledge_level": 4})
        assert response.status_code == 200 and response.json()["knowledge_level"] == 4
        assert len(queries) == 1
        db.expunge_all()
        queries.clear()
        assert client.delete(url).status_code == 204
        assert not queries
