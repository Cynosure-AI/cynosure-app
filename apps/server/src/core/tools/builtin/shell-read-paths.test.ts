import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { reviewShellCommand } from './shell-classifier.js'
import { findPrivateDataAccess, type ShellPathScope } from './shell-read-paths.js'

let base: string
let scope: ShellPathScope

beforeAll(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'cynosure-read-paths-')))
    for (const dir of ['home/.ssh', 'home/.config/cynosure/data/sqlite', 'home/project/src/lib', 'home/project/docs', 'home/scratch']) mkdirSync(join(base, dir), { recursive: true })
    writeFileSync(join(base, 'home/.ssh/id_rsa'), 'key')
    writeFileSync(join(base, 'home/.config/cynosure/data/sqlite/cynosure.db'), 'db')
    writeFileSync(join(base, 'home/project/src/a.ts'), 'a')
    writeFileSync(join(base, 'home/project/README.md'), 'readme')
    symlinkSync(join(base, 'home/.ssh'), join(base, 'home/project/docs/link'))
    symlinkSync(join(base, 'home/project/src'), join(base, 'home/project/inside'))
    scope = {
        cwd: join(base, 'home/project'),
        roots: [join(base, 'home/project'), join(base, 'home/scratch')],
        privatePaths: [join(base, 'home/.config/cynosure/data/sqlite')],
        homeDir: join(base, 'home'),
        env: { OPENAI_API_KEY: 'sk-test', HOME: join(base, 'home'), EDITOR: 'vi' },
    }
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

const review = (command: string, changes: Partial<ShellPathScope> = {}) => reviewShellCommand(command, 'linux', { ...scope, ...changes })

describe('reading inside the folders of the chat', () => {
    it.each([
        'ls -la',
        'cat README.md | grep -n "/api/chat" | head -20',
        'cat < README.md',
        'cat inside/a.ts',
        'cat ./src/../README.md',
        'cat ../scratch/notes.txt',
        'git status && git diff --stat',
        'git diff main..feature -- src/a.ts',
        'git show HEAD:src/a.ts',
        'git log --format="%h %s" -n 5',
        'find . -path "/x/*" -o -name "*.ts" 2>/dev/null',
        'grep -rn "/etc/passwd" src',
        'grep -rn -A 3 "/etc/passwd" src --include=*.{ts,vue}',
        'rg -g "*.ts" "^/home" src',
        "jq '.a[0] // .env' src/a.json",
        'cut -d / -f 1 README.md; cut -d/ -f1 README.md; sort -t / -k2 README.md',
        'cd src && cat a.ts',
        'for f in src/*.ts; do wc -l "$f"; done',
        'DIR=src; ls $DIR/lib',
        'echo "see /etc/hosts and ~/.ssh"',
        'date +%Y/%m/%d',
        'head -c 100 /dev/null',
        'ps aux | grep node',
        'cat $HOME/project/README.md ~/scratch/x',
        'grep "$OPENAI_KEY_NOT_SET" README.md',
    ])('runs %s', (command) => {
        expect(review(command)).toEqual({ readOnly: true, reasons: [] })
    })
})

describe('reading anywhere else', () => {
    it.each([
        'cat ~/.ssh/id_rsa',
        'cat "$HOME/.ssh/id_rsa"',
        'cat ${HOME}/.ssh/id_rsa',
        'cat /etc/passwd',
        'cat ../.ssh/id_rsa',
        'cat < ../.ssh/id_rsa',
        'cat docs/link/id_rsa',
        'cat docs/l*/id_rsa',
        'cat docs/*/id_rsa',
        'cat docs/[l]ink/id_rsa',
        'cat .*/.ssh/id_rsa',
        'cat {.,x}{.,y}/.ssh/id_rsa',
        'cat ~root/.bashrc',
        'cd .. && cat .ssh/id_rsa',
        'cd && cat .ssh/id_rsa',
        'cd - && ls',
        '(cd src); cat ../.ssh/id_rsa',
        'cd src; cat ../../.ssh/id_rsa',
        'cd missing; cat ../../.ssh/id_rsa',
        'A=~/.ssh; cat $A/id_rsa',
        'A=.; cat $A$A/.ssh/id_rsa',
        'A=..; cat $A/.ssh/id_rsa',
        'A=.; B=$A.; cat $B/.ssh/id_rsa',
        'A="src /etc/passwd"; cat $A',
        'A=/et; A+=c/passwd; cat $A',
        'for f in ~/.ssh/*; do cat "$f"; done',
        'for i in a b; do cd src; cd ..; cd ..; done; cat .ssh/id_rsa',
        'echo /etc/passwd | while read f; do cat "$f"; done',
        'cat <<< x; cat $_',
        "cat $'/etc/passwd'",
        'grep -e x /etc/passwd',
        'grep -f/etc/passwd x',
        'grep --file=/etc/passwd x',
        'grep -m 1 x /etc/passwd',
        'grep -R x .',
        'rg -L x',
        'find / -name id_rsa',
        'find . -samefile ~/.ssh/id_rsa',
        'wc --files0-from=/etc/passwd',
        'date -f /etc/passwd',
        'diff README.md /etc/passwd',
        'cut -- -d /etc/passwd',
        'git diff --no-index /dev/null /etc/passwd',
        'git blame --contents ../.ssh/id_rsa README.md',
        'CDPATH=.. cd .ssh && cat id_rsa',
        'echo $OPENAI_API_KEY',
        'echo "${OPENAI_API_KEY}"',
        'echo ${OPENAI_API_KEY:0:9}',
        'echo $OPENAI_API_KEY; OPENAI_API_KEY=x',
        'n=OPENAI_API_KEY; echo ${!n}',
        'cat <<EOF\n$OPENAI_API_KEY\nEOF',
        'export -p',
        'ps auxe',
        'jq -n env',
        "jq -n '$ENV.OPENAI_API_KEY'",
        'jq -n -f x.jq',
    ])('asks for %s', (command) => {
        const { readOnly, reasons } = review(command)
        expect(readOnly).toBe(false)
        expect(reasons.length).toBeGreaterThan(0)
    })

    it('names what the command reads', () => {
        expect(review('cat ~/.ssh/id_rsa').reasons).toEqual(['it reads `~/.ssh/id_rsa`, outside the folders of this chat'])
        expect(review('echo $OPENAI_API_KEY').reasons).toEqual(['it reads the environment variable `OPENAI_API_KEY`'])
    })

    it('asks when the command starts outside', () => {
        expect(review('ls', { cwd: join(base, 'home/.ssh') }).readOnly).toBe(false)
    })

    it('asks for a search above the keys even when the user allowed that folder', () => {
        const home = { cwd: join(base, 'home'), roots: [join(base, 'home')] }
        expect(review('cat .ssh/id_rsa', home).readOnly).toBe(true)
        expect(review('grep -r sk- .', home).reasons).toEqual(["Cynosure's own keys are below `.`"])
        expect(review('rg sk-', home).readOnly).toBe(false)
        expect(review('cat .config/cynosure/data/sqlite/cynosure.db', home).readOnly).toBe(false)
    })

    it('follows Windows paths', () => {
        const win = { cwd: 'C:\\work\\app', roots: ['C:\\work\\app'], privatePaths: [], homeDir: 'C:\\Users\\a' }
        const reviewWin = (command: string) => reviewShellCommand(command, 'win32', { ...scope, ...win }).readOnly
        expect(reviewWin('dir /s /b src')).toBe(true)
        expect(reviewWin('type src\\a.ts | findstr /i "/api"')).toBe(true)
        for (const command of ['type C:\\Users\\a\\.ssh\\id_rsa', 'type %USERPROFILE%\\.ssh\\id_rsa', 'type ..\\..\\x', 'type C:secret.txt', 'cd /d C:\\Users && dir', 'findstr x C:\\x.txt', 'findstr /g:C:\\x.txt y']) {
            expect(reviewWin(command), command).toBe(false)
        }
    })
})

describe('findPrivateDataAccess', () => {
    const find = (command: string) => findPrivateDataAccess(command, scope)

    it.each([
        'sqlite3 ~/.config/cynosure/data/sqlite/cynosure.db .dump',
        'cp -r $HOME/.config/cynosure/data/sqlite /tmp/x',
        'cat ~/.config/*/data/sql*/*.db',
        'cd ~/.config/cynosure/data && strings sqlite/cynosure.db',
        'D=~/.config/cynosure; strings $D/data/sqlite/cynosure.db',
        'python3 -c "print(open(\'$HOME/.config/cynosure/data/sqlite/cynosure.db\').read())"',
        'strings ../.config/cynosure/data/sqlite/cynosure.db',
    ])('finds %s', (command) => expect(find(command)).toBeTruthy())

    it.each(['npm test', 'ls ~/.config', 'cat src/sqlite/a.ts', 'grep -rn mcp-oauth src', 'rm -rf $UNKNOWN/x'])('leaves %s alone', (command) => {
        expect(find(command)).toBeNull()
    })
})
