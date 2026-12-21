"""Mirror confirmed legacy sender receipts and the matching report into Mention."""
import base64
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
from urllib.parse import urlsplit

root = Path(__file__).resolve().parents[1]
sender = Path(os.environ['MENTION_BRIEFING_SENDER_ROOT'])
sys.path.insert(0, str(sender))
from monitor.workspace import briefing_text


def same_text(report, sent):
    text = briefing_text(report)
    if sent == text:
        return True
    last = sent.split('\n')[-1]
    link = urlsplit(last)
    return (sent == text + '\n' + last and link.scheme == 'https' and bool(link.hostname)
            and link.path.endswith('/briefing') and link.query == 'day=' + report['day'])


def records(db):
    for table, kind in [('briefing_deliveries', 'text'), ('briefing_image_deliveries', 'image')]:
        for row in db.execute(f"SELECT id,day,message_id,updated_at,text FROM {table} WHERE state='succeeded'"):
            key, day, message, stamp, sent = row
            if not message or not str(message).isdecimal() or not sent:
                continue
            image_digest = json.loads(sent).get('report_digest') if kind == 'image' else None
            matches = {}
            for digest, payload in db.execute('SELECT digest,payload FROM daily_briefings WHERE day=?', (day,)):
                report = json.loads(payload)
                if digest == image_digest or (kind == 'text' and same_text(report, sent)):
                    matches[digest] = report
            # A rendered text can match multiple revisions. Keep the actual message
            # but never attribute unseen evidence to it in that case.
            report = next(iter(matches.values())) if len(matches) == 1 else None
            yield dict(delivery_id=key, day=day, format=kind, message_id=str(message),
                       sent_at=stamp, sent_content=sent, report=report)


def main():
    path = sender / 'state/monitor/monitor.sqlite3'
    db = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)
    try:
        db.execute('BEGIN')
        payload = json.dumps(list(records(db)), ensure_ascii=False).encode()
    finally:
        db.close()
    # Base64 confines message content to a single SQL literal; no payload in argv or logs.
    encoded = base64.b64encode(payload).decode()
    query = f"""
    INSERT INTO monitoring_sent_briefings
      (delivery_id,day,format,message_id,sent_at,sent_content,report)
    SELECT delivery_id,day,format,message_id,sent_at,sent_content,report
    FROM jsonb_to_recordset(convert_from(decode('{encoded}','base64'),'UTF8')::jsonb)
      AS x(delivery_id text, day date, format text, message_id text, sent_at timestamptz, sent_content text, report jsonb)
    ON CONFLICT(delivery_id) DO UPDATE SET report=excluded.report
    WHERE monitoring_sent_briefings.report IS NULL AND excluded.report IS NOT NULL
      AND monitoring_sent_briefings.message_id=excluded.message_id
      AND monitoring_sent_briefings.sent_content=excluded.sent_content;
    """
    subprocess.run([str(root/'.dev/tools/bin/docker'), 'exec','-i','mention-live-postgres-1',
                    'psql','-Xq','-v','ON_ERROR_STOP=1','-U','mention','-d','mention'],
                   check=True, input=query.encode(), timeout=60, stderr=subprocess.DEVNULL)


if __name__ == '__main__':
    main()
