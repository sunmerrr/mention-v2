"""Refresh unresolved Mention room titles using the running owner's inventory RPC."""
import base64
import json
import os
from pathlib import Path
import subprocess
import sys

project = Path(__file__).resolve().parents[1]
owner = Path(os.environ["MENTION_OWNER_PROJECT"])
sys.path.insert(0, str(owner))
from monitor.connection_rpc import request


def sql(statement):
    result = subprocess.run(
        ["/bin/bash", "-c",
         'source scripts/container-env.sh && exec docker exec -i mention-live-postgres-1 '
         'psql -XAtq -v ON_ERROR_STOP=1 -U mention -d mention'],
        cwd=project, input=statement, text=True, capture_output=True,
    )
    if result.returncode:
        raise RuntimeError(result.stderr.strip())
    return result.stdout.strip()


def refresh_display_names():
    # Join through the saved full room ID. The six digits are only a display label.
    sql("""
        BEGIN;
        UPDATE evidence_conversations e
        SET detail=jsonb_set(e.detail,'{conversation,room}',r.body->'name'),
            updated_at=now()
        FROM native_evidence_references n JOIN monitoring_rooms r ON r.room_id=n.room_id
        WHERE e.pk=n.conversation_pk AND e.active
          AND e.detail->'conversation'->>'room' LIKE '방 이름 확인 중 · %'
          AND r.body->>'name' IS DISTINCT FROM e.detail->'conversation'->>'room'
          AND r.body->>'name' IS NOT NULL;
        UPDATE monitoring_conversations c
        SET body=jsonb_set(c.body,'{room}',r.body->'name')
        FROM evidence_conversations e
        JOIN native_evidence_references n ON e.pk=n.conversation_pk
        JOIN monitoring_rooms r ON r.room_id=n.room_id
        WHERE c.source_id=e.source_id AND c.generation_pk=(
          SELECT generation_pk FROM monitoring_projection_state WHERE key='active')
          AND c.body->>'room' LIKE '방 이름 확인 중 · %'
          AND r.body->>'name' IS DISTINCT FROM c.body->>'room'
          AND r.body->>'name' IS NOT NULL;
        COMMIT;
    """)


def main():
    unresolved = "joined AND body->>'title_verified' IS DISTINCT FROM '1'"
    due = f"{unresolved} AND coalesce((body->>'title_next_check')::timestamptz, '-infinity') <= now()"
    ids = sql(f"SELECT room_id FROM monitoring_rooms WHERE {due}").splitlines()
    if not ids:
        return
    reply = request("inventory", path=owner / "state/monitor/connection.sock")
    if not reply["state"]["connected"] or reply["state"].get("stream_error"):
        raise RuntimeError("Room inventory unavailable")
    rooms = {str(room.chat_id): room for room in reply["cache"]["rooms"] if room.is_open}
    if not rooms:
        raise RuntimeError("Empty room inventory")
    updates = []
    for room_id in ids:
        room = rooms.get(room_id)
        title = ""
        if room and room.name_source in {"wire", "custom", "link"}:
            title = (room.name or "").replace("<코드1004>", "").strip()[:300]
        updates.append({"id": room_id, "title": title, "present": room is not None})
    encoded = base64.b64encode(json.dumps(updates).encode()).decode()
    sql(f"""
        BEGIN;
        SELECT pg_advisory_xact_lock(271826,1);
        UPDATE monitoring_rooms r SET body = r.body || jsonb_build_object(
          'name', CASE WHEN x->>'title' <> '' THEN x->>'title'
                       WHEN (x->>'present')::boolean THEN '방 이름 확인 중 · ' || right(room_id,6)
                       ELSE '현재 방 목록에서 확인 안 됨 · ' || right(room_id,6) END,
          'title_verified', (x->>'title' <> '')::integer,
          'title_checked_at', now(),
          'title_check_count', coalesce((body->>'title_check_count')::integer,0)+1,
          'title_next_check', now() + CASE coalesce((body->>'title_check_count')::integer,0)
              WHEN 0 THEN interval '10 minutes' WHEN 1 THEN interval '1 hour'
              ELSE interval '1 day' END)
        FROM jsonb_array_elements(convert_from(decode('{encoded}','base64'),'utf8')::jsonb) x
        WHERE r.room_id=x->>'id' AND {due};
        COMMIT;
    """)
    print(f"Checked {len(ids)} unresolved rooms, found {sum(bool(x['title']) for x in updates)} titles")


if __name__ == "__main__":
    main()
    refresh_display_names()
