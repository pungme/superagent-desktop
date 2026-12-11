import { describe, expect, it } from 'vitest'
import { liveDataVerdict, rawParts } from './live-data-guard'

const LIVE = '/Users/me/Library/Application Support/SuperAgent'
const v = (cmd: string): string | null => liveDataVerdict(cmd, [LIVE], 'use data_copy')

describe('live data guard', () => {
  it('refuses the command from the 2026-12-01 incident and its cousins', () => {
    for (const cmd of [
      `sqlite3 "${LIVE}/cove.db" ".backup /tmp/x/cove.db"`,
      `/usr/bin/sqlite3 ~/Library/Application\\ Support/SuperAgent/cove.db 'PRAGMA wal_checkpoint'`,
      `sqlite3 "$HOME/Library/Application Support/SuperAgent/transcripts.sqlite" .dump > /tmp/t.sql`,
      `cd ~/Library/"Application Support"/SuperAgent && sqlite3 cove.db .tables`,
      `D="$HOME/Library/Application Support/SuperAgent"; sqlite3 "$D/cove.db" .schema`,
      `cp "${LIVE}/cove.db" "${LIVE}/cove.db-wal" /tmp/x/`,
      `rm -f ~/Library/Application\\ Support/SuperAgent/cove.db-shm`,
      `python3 - <<'EOF'\nimport sqlite3, os\nsqlite3.connect(os.path.expanduser('~/Library/Application Support/SuperAgent/cove.db'))\nEOF`,
      `node -e "require('better-sqlite3')('${LIVE}/cove.db')"`,
      `COVE_USER_DATA="${LIVE}" npx playwright test e2e/smoke.spec.ts`,
      `echo x > "${LIVE}/cove.db"`,
      `COVE_PERF_DATA=~/Library/Application\\ Support/SuperAgent PERF=1 npx playwright test e2e/perf`
    ])
      expect(v(cmd) ?? `ALLOWED: ${cmd}`).toMatch(/^Blocked by Superagent .*use data_copy$/s)
  })

  it('knows the Windows data folder too', () => {
    const WIN = 'C:\\Users\\me\\AppData\\Roaming\\SuperAgent'
    const w = (cmd: string): string | null => liveDataVerdict(cmd, [WIN], 'use data_copy')
    for (const cmd of [
      `sqlite3 "${WIN}\\cove.db" .tables`,
      `sqlite3 C:\\Users\\me\\AppData\\Roaming\\SuperAgent\\cove.db .tables`,
      `sqlite3 /c/Users/me/AppData/Roaming/SuperAgent/cove.db .tables`,
      `sqlite3 "$APPDATA/SuperAgent/transcripts.sqlite" .dump`,
      `cp "%APPDATA%\\SuperAgent\\cove.db" C:\\tmp\\`
    ])
      expect(w(cmd) ?? `ALLOWED: ${cmd}`).toMatch(/^Blocked by Superagent .*use data_copy$/s)
  })

  it('names what it refused and says the safe way', () => {
    expect(v(`sqlite3 "${LIVE}/cove.db" .tables`)).toContain('sqlite3 on cove.db')
  })

  it('leaves quoted words, other folders and harmless looks alone', () => {
    for (const cmd of [
      `git commit -m "never run sqlite3 on ${LIVE}/cove.db"`,
      `git commit -F - <<'EOF'\nfix: sqlite3 "${LIVE}/cove.db" .backup stopped the app\nEOF`,
      `echo "sqlite3 ~/Library/Application Support/SuperAgent/cove.db"`,
      `ls -la "${LIVE}"`,
      `du -sh "${LIVE}/cove.db"`,
      `sqlite3 /tmp/copy/cove.db .tables`,
      `cp -c ~/Library/Caches/SuperAgent/data-copies/20261201-100000/cove.db /tmp/x/`,
      `COVE_PERF_DATA=/tmp/copy npx playwright test e2e/perf/budget-perf.spec.ts`,
      `sqlite3 "${LIVE}/Cookies" .tables`,
      `cd "${LIVE}" && ls`
    ])
      expect(v(cmd), cmd).toBeNull()
  })

  it('cuts commands at separators but keeps quotes and heredoc bodies with their command', () => {
    expect(rawParts(`a "x; y" && b | c\ncat <<EOF\nl1; l2\nEOF\nd`)).toEqual([
      'a "x; y"',
      'b',
      'c',
      'cat <<EOF\nl1; l2\nEOF',
      'd'
    ])
  })
})
