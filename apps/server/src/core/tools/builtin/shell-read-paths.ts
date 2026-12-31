/**
 * Follows the paths a shell command names, so that a command which only reads
 * still asks before it reads outside the folders of its chat, and so that no
 * command opens Cynosure's own credentials.
 *
 * A path is followed through variables set in the script, `cd`, globs and
 * links. Where that is not possible, the answer is "unknown", which asks.
 * Like the rest of the shell checks this reads the command text: it covers
 * what the allowlisted readers can do, not programs or scripts that are run
 * with approval.
 */
import { readdirSync, realpathSync, statSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { commandName, tokenize, type TokenizedScript } from './shell-guard.js'

export interface ShellPathScope {
    /** Real folder the command starts in. */
    cwd: string
    /** Folders the chat may read without asking. */
    roots: string[]
    /** Folders that hold credentials. A folder above one of them asks, even inside a root. */
    privatePaths: string[]
    platform?: NodeJS.Platform
    homeDir?: string
    env?: NodeJS.ProcessEnv
}

const MAX_CANDIDATES = 200
const MAX_LOOP_PASSES = 8

const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)(\+?)=([\s\S]*)$/
const PREFIX_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{'])
const LOOPS = new Set(['while', 'until', 'for', 'select'])
/** Environment variables without secrets. HOME and PWD are resolved as paths. */
const HARMLESS_VARIABLES = new Set(['HOME', 'PWD', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'LANG', 'TERM', 'TMPDIR', 'HOSTNAME', 'UID', 'EUID', 'RANDOM', 'SECONDS', 'LINENO', 'PIPESTATUS'])
/** Set by the shell from things this check does not follow. */
const UNKNOWN_VARIABLES = new Set(['_', 'OLDPWD', 'REPLY', 'BASH_REMATCH', 'DIRSTACK'])
const HARMLESS_FILES = new Set(['-', '/dev/null', '/dev/stdin', '/dev/zero', 'nul'])

/** Commands whose arguments are text or names, not files they print. */
const TEXT_COMMANDS = new Set([
    'echo', 'printf', 'basename', 'dirname', 'true', 'false', 'test', '[', '[[', ':', 'sleep', 'seq', 'which', 'whereis', 'where',
    'type', 'id', 'whoami', 'uname', 'hostname', 'pwd', 'free', 'uptime', 'lsblk', 'df', 'tr', 'read', 'popd', 'export', 'ps',
])
const GREPS = new Set(['grep', 'egrep', 'fgrep', 'rg'])
/** Short options that take the next word as a value, so that it is not the pattern. */
const GREP_VALUE_OPTION = /^-[a-zA-Z]*[ABCmdD]$/
const RG_VALUE_OPTION = /^-[a-zA-Z]*[ABCmgtTjMrEd]$/
/** Options whose value is a delimiter, which is often a slash. */
const DELIMITER_OPTIONS: Record<string, string> = { cut: '-d', sort: '-t', column: '-s' }

type Values = string[] | null // null: cannot be told
type Finding = 'outside' | 'private' | 'above-private' | 'unknown'

interface Command {
    name: string
    args: string[]
}

/** Why a command that only reads still needs approval. Empty when it stays inside the chat's folders. */
export function reviewReadPaths(script: TokenizedScript, scope: ShellPathScope): string[] {
    const reader = new PathReader(script, scope)
    const reasons = new Set<string>()
    const check = (word: string) => {
        const finding = reader.locate(word)
        if (finding) reasons.add(describe(word, finding))
    }

    if (reader.startsOutside(scope.cwd)) reasons.add(`it runs in \`${scope.cwd}\`, outside the folders of this chat`)
    for (const reason of reader.problems) reasons.add(reason)
    for (const text of [...script.segments.flat(), ...script.inputs, ...script.heredocs]) {
        if (text.includes('${!')) reasons.add('it reads a variable whose name cannot be told in advance')
        for (const name of reader.environmentVariables(text)) reasons.add(`it reads the environment variable \`${name}\``)
    }
    script.inputs.forEach(check)
    reader.loopWords.filter(hasGlob).forEach(check)
    for (const { name, args } of reader.commands) {
        const reason = readsBeyondItsArguments(name, args, scope.env ?? process.env)
        if (reason) reasons.add(reason)
        const files = fileArguments(name, args, reader.win)
        files.forEach(check)
        // These search the working directory when no path is named, and the credentials may be below it.
        if (name === 'rg' || (GREPS.has(name) && args.some((arg) => /^-[a-zA-Z]*r|^--recursive/.test(arg)))) check('.')
    }
    return [...reasons]
}

/** The word of a command that leads to Cynosure's credentials, or null. Covers every command, not only readers. */
export function findPrivateDataAccess(command: string, scope: ShellPathScope): string | null {
    const win = (scope.platform ?? process.platform) === 'win32'
    const home = scope.homeDir ?? os.homedir()
    // Also finds paths inside quoted scripts, such as python -c "open('…')".
    const text = win ? command.toLowerCase().replaceAll('/', '\\') : command
    for (const dir of scope.privatePaths) {
        const spellings = [dir, ...(dir.startsWith(home) ? ['~', '$HOME', '${HOME}', '%USERPROFILE%'].map((name) => name + dir.slice(home.length)) : [])]
        const found = spellings.find((spelling) => {
            const start = text.indexOf(win ? spelling.toLowerCase() : spelling)
            return start !== -1 && !/[\w-]/.test(text[start + spelling.length] ?? '')
        })
        if (found) return found
    }
    const script = tokenize(command, !win)
    const reader = new PathReader(script, scope)
    return [...script.segments.flat(), ...script.inputs, ...script.redirects].find((word) => reader.locate(word) === 'private') ?? null
}

function describe(word: string, finding: Finding): string {
    const shown = word.length > 120 ? `${word.slice(0, 120)}…` : word
    if (finding === 'private') return `\`${shown}\` leads to Cynosure's own keys`
    if (finding === 'above-private') return `Cynosure's own keys are below \`${shown}\``
    return finding === 'outside'
        ? `it reads \`${shown}\`, outside the folders of this chat`
        : `it cannot be told in advance where \`${shown}\` leads`
}

const hasGlob = (word: string) => /[*?[]/.test(word)

/** Ways to print more than the files a command names. */
function readsBeyondItsArguments(name: string, args: string[], env: NodeJS.ProcessEnv): string | null {
    if (name === 'cd' && (args.includes('-') || env.CDPATH)) return 'it cannot be told in advance where `cd` leads'
    if (name === 'export' && !args.some((arg) => ASSIGNMENT.test(arg))) return '`export` can list all environment variables'
    if (name === 'ps' && args.some((arg) => /^-E$|^[acefhjklmnrsuvwxSTX]*e[acefhjklmnrsuvwxSTX]*$/.test(arg))) return '`ps` with these options shows the environment of other programs'
    if (name === 'jq') {
        if (args.some((arg) => /^-[a-zA-Z]*f|^--from/.test(arg))) return '`jq` runs a program from a file'
        if (args.some((arg) => /\$ENV\b|(?<![.\w"])env\b|\b(import|include)\b/.test(arg))) return '`jq` can read environment variables or other files here'
    }
    if (GREPS.has(name) && args.some((arg) => name === 'rg' ? /^-[a-zA-Z]*L|^--fol/.test(arg) : /^-[a-zA-Z]*R|^--deref/.test(arg))) return `\`${name}\` follows links here, which can lead out of the folders of this chat`
    return null
}

/** The arguments that can name files. Patterns, filters and delimiters are left out, because they often look like paths. */
function fileArguments(name: string, args: string[], win: boolean): string[] {
    if (name === 'cd' && !win && !folderArgument(args)) return ['~']
    if (name === 'type' && win) return args
    const hasPatternOption = name === 'findstr' && args.some((arg) => /^\/[cg]:/i.test(arg))
    if (TEXT_COMMANDS.has(name)) return args.filter(hasGlob)
    if (win) {
        // Switches such as /s and /i; the ones that name files keep their value.
        args = args.flatMap((arg) => /^\/[a-z?]{1,2}(:.*)?$/i.test(arg) ? (/^\/[gfd]:/i.test(arg) ? [arg.slice(3)] : []) : [arg])
    }
    if (GREPS.has(name)) return withoutPattern(args, name === 'rg' ? RG_VALUE_OPTION : GREP_VALUE_OPTION)
    // A jq program from a file is refused before, so the first argument is the program.
    if (name === 'jq') return withoutFirst(args)
    if (name === 'findstr') return hasPatternOption ? args : withoutFirst(args)
    if (name === 'find') return findArguments(args)
    const delimiter = DELIMITER_OPTIONS[name]
    if (delimiter) {
        const end = args.includes('--') ? args.indexOf('--') : args.length
        return args.filter((arg, index) => index >= end || (!arg.startsWith(delimiter) && args[index - 1] !== delimiter))
    }
    return args
}

const folderArgument = (args: string[]) => args.find((arg) => !/^-[a-zA-Z]+$|^--$|^\/d$/i.test(arg))

/** Drops the pattern of a search, unless it comes from an option. */
function withoutPattern(args: string[], valueOption: RegExp): string[] {
    return args.some((arg) => /^-[a-zA-Z0-9]*[ef]|^--(r|f)/.test(arg)) ? args : withoutFirst(args, valueOption)
}

/** Drops the first argument that is no option. */
function withoutFirst(args: string[], valueOption?: RegExp): string[] {
    let literal = false
    for (let index = 0; index < args.length; index++) {
        const arg = args[index]
        if (!literal && arg === '--') { literal = true; continue }
        if (!literal && valueOption?.test(arg)) { index++; continue }
        if (literal || !arg.startsWith('-')) return args.filter((_, other) => other !== index)
    }
    return args
}

/** `find` names its folders first; of the tests after them, few read a file. */
function findArguments(args: string[]): string[] {
    let start = 0
    while (/^-([HLP]|O\d?|D)$/.test(args[start] ?? '')) start += args[start] === '-D' ? 2 : 1
    const tests = args.findIndex((arg, index) => index >= start && /^[-(!]/.test(arg))
    if (tests === -1) return args.slice(start)
    return [...args.slice(start, tests), ...args.filter((_, index) => index > tests && /^-(files0-from|samefile|newer\w*)$/.test(args[index - 1]))]
}

/** Knows the working directories and variables of a script, and tells where its words lead. */
class PathReader {
    readonly win: boolean
    readonly commands: Command[] = []
    readonly loopWords: string[] = []
    /** What makes it impossible to follow the script. */
    readonly problems: string[] = []

    private readonly path: typeof path.posix
    private readonly home: string
    private readonly env: NodeJS.ProcessEnv
    private readonly roots: string[]
    private readonly privatePaths: string[]
    private readonly variables = new Map<string, Values>()
    /** Every folder the command may be in. A subshell or a failed `cd` goes back, so earlier ones stay possible. */
    private readonly folders: Set<string>

    constructor(script: TokenizedScript, scope: ShellPathScope) {
        this.win = (scope.platform ?? process.platform) === 'win32'
        this.path = this.win ? path.win32 : path.posix
        this.home = scope.homeDir ?? os.homedir()
        this.env = scope.env ?? process.env
        this.roots = scope.roots.map((root) => this.real(this.path.resolve(root)))
        this.privatePaths = scope.privatePaths.map((dir) => this.real(this.path.resolve(dir)))
        this.folders = new Set([this.real(this.path.resolve(scope.cwd))])
        this.readScript(script.segments)
    }

    /** Where a word leads when it is used as a path; null when it stays inside the chat's folders. */
    locate(word: string): Finding | null {
        let finding: Finding | null = null
        for (const candidate of this.pathsIn(word)) {
            const values = this.expand(candidate)
            const found = values ? this.locateValues(values) : 'unknown'
            if (found === 'private') return found
            finding = finding === 'outside' ? finding : found ?? finding
        }
        return finding
    }

    startsOutside(folder: string): boolean {
        const finding = this.judge(this.real(this.path.resolve(folder)))
        return finding === 'outside' || finding === 'private'
    }

    /** Variables in a text that come from the server's environment and may hold secrets. */
    environmentVariables(text: string): string[] {
        const names = [...text.matchAll(/\$\{?!?([A-Za-z_][A-Za-z0-9_]*)/g)].map((match) => match[1])
        if (this.win) names.push(...[...text.matchAll(/%([^%\s:]+)[^%\s]*%/g)].map((match) => match[1]))
        return [...new Set(names)].filter((name) => !HARMLESS_VARIABLES.has(name) && this.env[name] !== undefined)
    }

    // ─── Reading the script ─────────────────────────────

    private readScript(segments: string[][]): void {
        const moves: string[][] = []
        for (const segment of segments) {
            let start = 0
            while (PREFIX_KEYWORDS.has(segment[start])) start++
            if (segment[start] === 'for' || segment[start] === 'select') {
                const words = segment[start + 2] === 'in' ? segment.slice(start + 3) : []
                this.loopWords.push(...words)
                for (const word of words.length ? words : ['$@']) this.setVariable(segment[start + 1], this.constant(word))
                continue
            }
            let match: RegExpExecArray | null
            while ((match = ASSIGNMENT.exec(segment[start] ?? ''))) {
                this.assign(match)
                start++
            }
            if (segment[start] === undefined) continue
            const name = commandName(segment[start])
            const args = segment.slice(start + 1)
            this.commands.push({ name, args })
            if (name === 'export') for (const arg of args) if ((match = ASSIGNMENT.exec(arg))) this.assign(match)
            if (name === 'read') for (const arg of args) if (/^[A-Za-z_]\w*$/.test(arg)) this.setVariable(arg, null)
            if (name === 'printf' && args[0]?.startsWith('-v')) this.setVariable(args[0].slice(2) || args[1], null)
            if (name === 'cd' || name === 'pushd') moves.push(args)
        }
        // In a loop, every `cd` can run again from where the last one led.
        const passes = segments.some((segment) => segment.slice(0, 3).some((word) => LOOPS.has(word))) ? MAX_LOOP_PASSES : 1
        for (let pass = 0; pass < passes; pass++) {
            const before = this.folders.size
            for (const args of moves) this.changeFolder(args)
            if (this.folders.size === before) break
            if (pass === passes - 1 && passes > 1) this.problems.push('it cannot be told in advance in which folder it reads')
        }
    }

    private assign([, name, append, value]: RegExpExecArray): void {
        this.setVariable(name, append ? null : this.constant(value))
        if (/^(HOME|PWD|OLDPWD|CDPATH)$/.test(name)) this.problems.push(`setting \`${name}\` can change which files are read`)
    }

    private setVariable(name: string | undefined, values: Values): void {
        if (!name) return
        const known = this.variables.has(name) ? this.variables.get(name)! : []
        this.variables.set(name, known && values ? [...known, ...values] : null)
    }

    /** The value of a variable, if it depends on no other one: those may change until it is used. */
    private constant(word: string): Values {
        if (/\s/.test(word) || /\$(?!\{?(HOME|PWD)\b)/.test(word)) return null
        return this.expand(word)
    }

    private changeFolder(args: string[]): void {
        const target = folderArgument(args) ?? '~'
        const values = target === '-' || /^[+-]\d+$/.test(target) || this.env.CDPATH ? null : this.expand(target)
        const reached = values && this.walk(values)
        if (!Array.isArray(reached)) return // `cd` itself is reported when its argument is checked.
        for (const folder of reached) {
            if (this.folders.size >= MAX_CANDIDATES) return void this.problems.push('it cannot be told in advance in which folder it reads')
            try { if (statSync(folder).isDirectory()) this.folders.add(folder) } catch { /* `cd` fails and stays where it is. */ }
        }
    }

    // ─── Following a path ───────────────────────────────

    /** The parts of a word that can be a path: the word itself, or the value of an option. */
    private pathsIn(word: string): string[] {
        if (HARMLESS_FILES.has(word.toLowerCase())) return []
        if (!word.startsWith('-')) {
            const equals = /^[A-Za-z_-][\w-]*=(.+)$/.exec(word)
            return equals ? [word, equals[1]] : [word]
        }
        const equals = word.indexOf('=')
        if (equals !== -1) return [word.slice(equals + 1)]
        // -f/etc/x, -I../x, -f~/x, -f$X
        const start = word.search(/[/\\~$]|\.\./)
        return start === -1 ? [] : [word.slice(start)]
    }

    private expand(word: string): Values {
        if (this.win && /[%^]|\$env:/i.test(word)) return null
        if (/^~[^/\\]/.test(word)) return null
        const text = word.startsWith('~') ? this.home + word.slice(1) : word
        let values = ['']
        for (const part of text.split(/(\$\{\w+\}|\$\w+)/)) {
            const name = /^\$\{?(\w+)\}?$/.exec(part)?.[1]
            const options = name === undefined ? (part.includes('$') ? null : [part]) : this.valuesOf(name)
            if (!options || values.length * options.length > MAX_CANDIDATES) return null
            values = values.flatMap((value) => options.map((option) => value + option))
        }
        return values
    }

    private valuesOf(name: string): Values {
        const inherited = this.env[name] ?? ''
        if (this.variables.has(name)) {
            // It may be used before it is set.
            const values = this.variables.get(name)!
            return values && inherited ? [...values, inherited] : values
        }
        if (name === 'HOME') return [this.home]
        if (name === 'PWD') return [...this.folders]
        if (UNKNOWN_VARIABLES.has(name) || /^\d/.test(name)) return null
        return /\s/.test(inherited) ? null : [inherited]
    }

    private locateValues(values: string[]): Finding | null {
        const reached = this.walk(values)
        if (!Array.isArray(reached)) return reached
        const findings = reached.map((target) => this.judge(target))
        return findings.find((finding) => finding === 'private') ?? findings.find(Boolean) ?? null
    }

    /** Every place the values lead to from every possible folder, with globs matched and links resolved. */
    private walk(values: string[]): string[] | 'unknown' {
        const reached = new Set<string>()
        for (const value of values) {
            // An alternative with a dot or slash could build `..`.
            const braces = value.match(/\{[^{}]*(,|\.\.)[^{}]*\}/g) ?? []
            if (braces.some((brace) => !/^\{[\w-]+(,[\w-]+)*\}$/.test(brace))) return 'unknown'
            if (this.win && /^[A-Za-z]:(?![\\/])/.test(value)) return 'unknown'
            const { root } = this.path.parse(value)
            const steps = value.slice(root.length).split(this.win ? /[\\/]+/ : /\/+/).filter((step) => step && step !== '.')
            // `.*` also matches `..`.
            if (steps.some((step) => /^\.[*?[{]/.test(step))) return 'unknown'
            for (const folder of root ? [this.path.resolve([...this.folders][0], root)] : this.folders) {
                let places = [folder]
                for (const step of steps) {
                    places = [...new Set(places.flatMap((place) => this.step(place, step)))]
                    if (places.length > MAX_CANDIDATES) return 'unknown'
                }
                for (const place of places) reached.add(place)
            }
        }
        return [...reached]
    }

    private step(place: string, step: string): string[] {
        if (step === '..') return [this.path.dirname(place)]
        const literal = this.path.join(place, step)
        if (!hasGlob(step) && !step.includes('{')) return [this.real(literal)]
        const pattern = new RegExp(`^${step.replace(/\[[^\]]*\]|\{[^{}]*\}|[\s\S]/g, (part) =>
            part.length > 1 && part[0] === '[' ? '.' : part === '*' || (part.length > 1 && part[0] === '{') ? '.*' : part === '?' ? '.' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))}$`, this.win ? 'is' : 's')
        let names: string[] = []
        try { names = readdirSync(place).filter((name) => pattern.test(name)) } catch { /* Not a folder: the glob matches nothing. */ }
        // The unmatched word itself is passed on to the command.
        return [literal, ...names.map((name) => this.real(this.path.join(place, name)))]
    }

    private judge(target: string): Finding | null {
        if (this.privatePaths.some((dir) => this.isWithin(dir, target))) return 'private'
        if (!this.roots.some((root) => this.isWithin(root, target))) return 'outside'
        return this.privatePaths.some((dir) => this.isWithin(target, dir)) ? 'above-private' : null
    }

    /** Resolves links. What does not exist yet keeps its name below its real parent. */
    private real(target: string): string {
        const missing: string[] = []
        for (let current = target; ;) {
            try {
                return this.path.join(realpathSync(current), ...missing)
            } catch {
                const parent = this.path.dirname(current)
                if (parent === current) return target
                missing.unshift(this.path.basename(current))
                current = parent
            }
        }
    }

    private isWithin(parent: string, child: string): boolean {
        const relative = this.path.relative(parent, child)
        return relative === '' || (relative !== '..' && !relative.startsWith(`..${this.path.sep}`) && !this.path.isAbsolute(relative))
    }
}
