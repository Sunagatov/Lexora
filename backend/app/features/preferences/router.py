
from fastapi import APIRouter

from app.shared.deps import Database

from .schemas import Preferences, PreferencesPatch
from .service import get_preferences, update_preferences

router = APIRouter(prefix="/api/preferences", tags=["preferences"])


@router.get("", response_model=Preferences)
def read_preferences(db: Database):
    return get_preferences(db)


@router.patch("", response_model=Preferences)
def save_preferences(patch: PreferencesPatch, db: Database):
    return update_preferences(db, patch)
