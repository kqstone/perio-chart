from __future__ import annotations

import json

from sqlalchemy import MetaData, event
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from app.config import settings

naming_convention = {
    "ix": "ix_%(column_0_label)s",
    "uq": "uq_%(table_name)s_%(column_0_name)s",
    "ck": "ck_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
    "pk": "pk_%(table_name)s",
}


class Base(DeclarativeBase):
    metadata = MetaData(naming_convention=naming_convention)


def _create_engine():
    if settings.is_sqlite:
        # Standalone single-process install. account-kit tables live in
        # the auth schema on PostgreSQL; SQLite has no schemas, so map
        # auth -> default. WAL is enabled once at init (persistent in
        # the db file); per-connection pragmas go through the connect
        # listener below.
        engine = create_async_engine(
            settings.DATABASE_URL,
            json_serializer=lambda obj: json.dumps(obj, ensure_ascii=False),
        ).execution_options(schema_translate_map={"auth": None})

        @event.listens_for(engine.sync_engine, "connect")
        def _sqlite_pragmas(dbapi_connection, _record):
            cursor = dbapi_connection.cursor()
            # Writers queue instead of failing instantly under the
            # short write bursts of a clinic LAN (autosave + locks).
            cursor.execute("PRAGMA busy_timeout = 10000")
            cursor.execute("PRAGMA foreign_keys = ON")
            cursor.close()

        return engine
    # ensure_ascii=False: asyncpg rejects \uXXXX escapes in JSONB payloads,
    # and audit changes carry Chinese labels.
    return create_async_engine(
        settings.DATABASE_URL,
        pool_pre_ping=True,
        json_serializer=lambda obj: json.dumps(obj, ensure_ascii=False),
    )


engine = _create_engine()
async_session_maker = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)


async def get_db():
    async with async_session_maker() as session:
        yield session
