"""Request-scoped Supabase authentication and admin authorization."""

from dataclasses import dataclass
from typing import Annotated
from uuid import UUID

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from supabase import Client, create_client

from app.core.config import settings

bearer_scheme = HTTPBearer(auto_error=False)


def get_admin_supabase_client(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
) -> Client:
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
            raise ValueError("Supabase did not return an authenticated user.")
        user_id = str(UUID(str(user.id)))
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="The access token is invalid or expired.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from None

    try:
        # Apply the caller's JWT to every PostgREST query, including the admin check.
        client.postgrest.auth(credentials.credentials)
        rows = (
            client.table("admin_users")
            .select("user_id")
            .eq("user_id", user_id)
            .limit(1)
            .execute()
            .data
        )
        if not rows:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Administrator access is required.",
            )
        return client
    except HTTPException:
        raise
    except Exception:
        # Do not include credentials or SDK response details in API errors or logs.
        raise HTTPException(status_code=503, detail="Unable to verify administrator access in Supabase.") from None


AdminSupabase = Annotated[Client, Depends(get_admin_supabase_client)]


@dataclass(frozen=True)
class FacultyIdentity:
    """Authenticated faculty identity resolved through faculty_user_mappings."""

    client: Client
    auth_user_id: UUID
    faculty_id: UUID


def get_faculty_identity(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
) -> FacultyIdentity:
    """Authenticate a Supabase user and resolve exactly their mapped faculty row."""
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
            raise ValueError("Supabase did not return an authenticated user.")
        auth_user_id = UUID(str(user.id))
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="The access token is invalid or expired.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from None

    try:
        # Query under the caller JWT so mapping RLS limits faculty to its own row.
        client.postgrest.auth(credentials.credentials)
        rows = (
            client.table("faculty_user_mappings")
            .select("faculty_id, auth_user_id")
            .eq("auth_user_id", str(auth_user_id))
            .limit(2)
            .execute()
            .data
            or []
        )
        if not rows:
            raise HTTPException(status_code=403, detail="A faculty identity mapping is required.")
        if len(rows) != 1 or str(rows[0].get("auth_user_id")) != str(auth_user_id):
            raise HTTPException(status_code=503, detail="Faculty identity mapping is ambiguous or inconsistent.")
        faculty_id = UUID(str(rows[0].get("faculty_id")))
        return FacultyIdentity(client=client, auth_user_id=auth_user_id, faculty_id=faculty_id)
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=503, detail="Unable to verify the faculty identity mapping.") from None


FacultySupabase = Annotated[FacultyIdentity, Depends(get_faculty_identity)]
