import json
import warnings
from typing import cast

import pytest
from pydantic import ValidationError
from pydantic.json_schema import PydanticJsonSchemaWarning

from app.features.words.ai_curation.schemas import (
    AiCurationAllowedValues,
    AiCurationWord,
    WordCreateV2,
    WordUpdateV2,
)
from app.features.words.ai_review.schemas import (
    AiReviewAllowedValues,
    AiReviewImportRequest,
    AiReviewImportWord,
    AiReviewWord,
)
from app.features.words.constants import PROGRESS_SOURCE_JSON_IMPORT
from app.features.words.schemas import WordResponse, WordUpdate


def _bad_review_words(data: list[dict[str, object]]) -> list[AiReviewImportWord]:
    return cast(list[AiReviewImportWord], data)


def test_ai_review_import_allows_clean_example_enrichment() -> None:
    words = [
        AiReviewImportWord(
            id=10,
            term="mortgage",
            translation_entries=["ипотека"],
            example_entries=[
                "They applied for a mortgage last month.",
                "The mortgage payment is due tomorrow.",
                "Higher rates made the mortgage more expensive.",
            ],
            part_of_speech="noun",
            countability="countable",
        )
    ]
    payload = AiReviewImportRequest(
        topic_id=1,
        dry_run=False,
        words=words,
    )

    assert payload.schema_version == "lexora.ai-review.v1"
    assert payload.words[0].example_entries == [
        "They applied for a mortgage last month.",
        "The mortgage payment is due tomorrow.",
        "Higher rates made the mortgage more expensive.",
    ]


def test_ai_review_import_rejects_unknown_countability() -> None:
    words = _bad_review_words([{"id": 10, "term": "cash", "countability": "Sometimes"}])
    with pytest.raises(ValidationError):
        AiReviewImportRequest(
            topic_id=1,
            words=words,
        )


def test_ai_review_import_rejects_explicit_null_translations() -> None:
    words = _bad_review_words([{"id": 10, "term": "cash", "translations": None}])
    with pytest.raises(ValidationError):
        AiReviewImportRequest(
            topic_id=1,
            words=words,
        )


def test_word_update_accepts_json_import_progress_source() -> None:
    payload = WordUpdate(knowledge_level=3, progress_source=PROGRESS_SOURCE_JSON_IMPORT)

    assert payload.progress_source == PROGRESS_SOURCE_JSON_IMPORT


@pytest.mark.parametrize(
    ("model", "data"),
    [
        (AiReviewImportWord, {"id": 1, "term": "sample"}),
        (WordUpdateV2, {"id": 1}),
        (WordCreateV2, {"term": "sample", "target_topic_refs": [{"topic_id": 1}], "translation_entries": ["пример"]}),
    ],
)
def test_import_register_is_serializable_and_distinguishes_omission_from_null(model, data) -> None:
    omitted = model.model_validate(data)
    assert json.loads(omitted.model_dump_json())["register"] is None
    assert "register" not in omitted.model_dump(exclude_unset=True)
    for value in (None, "formal"):
        supplied = model.model_validate({**data, "register": value})
        assert supplied.model_dump(exclude_unset=True)["register"] == value
    with pytest.raises(ValidationError):
        model.model_validate({**data, "register": "unknown"})


def test_word_schemas_publish_serializable_register_defaults() -> None:
    with warnings.catch_warnings():
        warnings.simplefilter("error", PydanticJsonSchemaWarning)
        for model in (AiReviewAllowedValues, AiReviewWord, AiCurationAllowedValues, AiCurationWord, WordResponse):
            assert "register" in model.model_json_schema()["properties"]
