"""Authenticated identity endpoint for role-aware frontend routing."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials
from supabase import create_client

from app.core.auth import bearer_scheme
from app.core.config import settings

router = APIRouter(prefix="/auth", tags=["authentication"])


@router.get("/me")
def current_identity(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
) -> dict[str, str]:
    """Return only the role established from admin_users or faculty_user_mappings."""
    if credentials is None or credentials.scheme.lower() != "bearer" or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="A valid Supabase access token is required.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    try:
        supabase_url, publishable_key = settings.require_supabase()
    except RuntimeError as error:
        raise HTTPException(status_code=503, detail=str(error)) from None
    try:
        client = create_client(supabase_url, publishable_key)
    except Exception:
        raise HTTPException(status_code=503, detail="Unable to initialize Supabase access.") from None

    try:
        user_response = client.auth.get_user(credentials.credentials)
        user = getattr(user_response, "user", None)
        if user is None:
            raise ValueError("Authenticated user was not returned.")
        user_id = UUID(str(user.id))
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="The access token is invalid or expired.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from None

    try:
        client.postgrest.auth(credentials.credentials)
        admins = client.table("admin_users").select("user_id").eq("user_id", str(user_id)).limit(1).execute().data or []
        if admins:
            return {"user_id": str(user_id), "role": "administrator"}

        mappings = (
            client.table("faculty_user_mappings")
            .select("faculty_id, auth_user_id")
            .eq("auth_user_id", str(user_id))
            .limit(2)
            .execute()
            .data
            or []
        )
        if not mappings:
            raise HTTPException(status_code=403, detail="This account is not authorized as an administrator or mapped faculty member.")
        if len(mappings) != 1 or str(mappings[0].get("auth_user_id")) != str(user_id):
            raise HTTPException(status_code=503, detail="Faculty identity mapping is ambiguous or inconsistent.")
        faculty_id = UUID(str(mappings[0].get("faculty_id")))
        return {"user_id": str(user_id), "role": "faculty", "faculty_id": str(faculty_id)}
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=503, detail="Unable to verify the authenticated application role.") from None
