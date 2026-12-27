"""Host-side PokerGosu watchdog, invoked once per minute by launchd."""
import datetime
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import urllib.request
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
HOME = Path.home()
DATA = HOME / "Library/Application Support/Mention/forum-watchdog"
STATE = DATA / "state.json"
BIN = ROOT / ".dev/tools/bin/docker"
ENV = dict(os.environ, DOCKER_HOST=f"unix://{ROOT}/.dev/infra/lima/mention-live/sock/docker.sock",
           DOCKER_CONFIG=str(ROOT / ".dev/infra/docker-client"))
SQL = """select json_build_object(
 'heartbeat', (select extract(epoch from max(updated_at)) from collector_state where key like 'heartbeat:%'),
 'monitor', (select value from collector_state where key='extension_monitor'),
 'updated', (select extract(epoch from updated_at) from collector_state where key='extension_monitor')
);"""


def run(*args):
    return subprocess.check_output([str(BIN), *args], env=ENV, timeout=12,
                                   stderr=subprocess.DEVNULL, text=True).strip()


def check():
    issues = {}
    probes = [
        ('PostgreSQL 컨테이너', [str(BIN), 'exec', 'mention-live-postgres-1', 'df', '-Pk', '/var/lib/postgresql/data']),
        ('운영 VM', [str(ROOT / '.dev/tools/lima/bin/limactl'), 'shell', 'mention-live', '--',
                    'df', '-Pk', '/home/we.guest/.local/share/docker/volumes']),
    ]
    failures = []
    for location, command in probes:
        try:
            output = subprocess.check_output(command, env=dict(ENV, LIMA_HOME=str(ROOT / '.dev/infra/lima')),
                                             timeout=12, stderr=subprocess.PIPE, text=True)
            used = int(output.splitlines()[-1].split()[-2].rstrip('%'))
        except (OSError, subprocess.SubprocessError, ValueError, IndexError) as error:
            reason = '12초 시간 초과' if isinstance(error, subprocess.TimeoutExpired) else str(error)
            failures.append(f'{location}: {reason}')
            with (DATA / 'last-disk-probe-error.txt').open('w') as log:
                print(datetime.datetime.now().astimezone().isoformat(), *failures,
                      getattr(error, 'stderr', '') or '', sep='\n', file=log)
            continue
        if used >= 90:
            issues['disk'] = f'가상디스크 사용률 {used}%. 저장 중단 위험. 빌드 캐시와 DB 사용량을 확인하고 여유 공간을 확보하세요.'
        break
    else:
        issues['disk_probe'] = '가상디스크 조회 실패. ' + ' / '.join(failures)
    try:
        with urllib.request.urlopen('http://127.0.0.1:8791/health', timeout=5) as response:
            if json.load(response)['data']['status'] != 'healthy':
                raise ValueError()
    except (OSError, KeyError, ValueError):
        issues['ingest'] = '수집 서버 상태 확인 실패. 새 본문 저장이 지연될 수 있습니다. ingest 기동 로그를 확인하세요.'
    try:
        db = json.loads(run('exec', 'mention-live-postgres-1', 'psql', '-XAt', '-v', 'ON_ERROR_STOP=1',
                            '-U', 'mention', '-d', 'mention', '-c', SQL))
    except (OSError, subprocess.SubprocessError, ValueError):
        issues['db'] = 'PostgreSQL 조회 실패. 저장 확인이 불가능합니다. 디스크 여유와 DB 복구 로그를 확인하세요.'
        return issues
    now = time.time()
    if now - (db['heartbeat'] or 0) > 300:
        issues['heartbeat'] = '크롬 확장 응답이 5분 넘게 없습니다. Chrome 실행 상태와 확장의 사이트 권한을 확인하세요.'
    monitor = db['monitor'] or {}
    if monitor.get('status') != 'running':
        issues['monitor'] = f"수집 상태 {monitor.get('status')}, 사유 {monitor.get('reason')}. 확장 상태를 확인하고 수집을 재개하세요."
    else:
        due = (monitor.get('nextAt') or 0) / 1000 or db['updated'] or 0
        if now > due + 600:
            issues['overdue'] = '예정 시각을 10분 넘겨도 수집 진행 기록이 없습니다. 수집 탭과 마지막 요청의 오류를 확인하세요.'
    return issues


def save(state):
    tmp = STATE.with_suffix('.tmp')
    tmp.write_text(json.dumps(state, ensure_ascii=False))
    tmp.replace(STATE)


def notify(message):
    url = (DATA / 'webhook').read_text().strip()
    parts = urlsplit(url)
    if parts.scheme != 'https' or parts.hostname != 'discord.com' or not parts.path.startswith('/api/webhooks/'):
        raise ValueError('Invalid Discord webhook')
    body = json.dumps({'content': message, 'allowed_mentions': {'parse': []}}).encode()
    req = urllib.request.Request(url, data=body, headers={'Content-Type': 'application/json', 'User-Agent': 'Mention/1.0'})
    with urllib.request.urlopen(req, timeout=10) as response:
        if response.status != 204 and response.status != 200:
            raise OSError('Discord delivery failed')


def main():
    os.umask(0o077)
    DATA.mkdir(parents=True, exist_ok=True)
    issues = check()
    state = json.loads(STATE.read_text()) if STATE.exists() else {'codes': [], 'pending': []}
    codes = sorted(issues)
    if codes != state['codes']:
        stamp = datetime.datetime.now().astimezone().isoformat(timespec='seconds')
        message = ('🚨 포커고수 수집 경고 · ' + stamp + '\n' + '\n'.join(issues.values())
                   if codes else '✅ 포커고수 수집 감시 정상 · ' + stamp + '\n디스크·DB·수집 서버·확장 응답과 수집 일정을 확인했습니다.')
        state['pending'].append(message)
        state['codes'] = codes
    state['checked_at'] = time.time()
    save(state)
    while state['pending']:
        try:
            notify(state['pending'][0])
        except (OSError, ValueError):
            return 1
        state['pending'].pop(0)
        save(state)
    return 0


if __name__ == '__main__':
    sys.exit(main())
