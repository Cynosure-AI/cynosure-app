/**
 * Decides whether a shell command only reads, so it may run without approval
 * while the shell tool follows default approval, and at all in a Read Only chat.
 *
 * This is an allowlist: a command is read-only only when every simple command
 * in it is a known reader with no writing options, and it neither redirects
 * output to a file nor substitutes commands. Shell syntax (if, for, while)
 * and builtins that only affect the shell itself are not commands and pass.
 * Anything else asks. With the folders of a chat given, a command that would
 * read anywhere else asks too. The model's own description of the command is
 * never consulted.
 */
import { commandName, tokenize } from './shell-guard.js'
import { reviewReadPaths, type ShellPathScope } from './shell-read-paths.js'

export interface ShellCommandReview {
    readOnly: boolean
    /** Why the command needs approval; empty when it is read-only. */
    reasons: string[]
}

/** Commands that only read, unless an option in WRITING_OPTIONS is present. */
const READ_ONLY_COMMANDS = new Set([
    'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'rg', 'find', 'fd', 'pwd', 'echo', 'printf',
    'which', 'whereis', 'type', 'file', 'stat', 'du', 'df', 'tree', 'diff', 'cmp', 'sort', 'uniq', 'cut', 'nl',
    'basename', 'dirname', 'realpath', 'readlink', 'date', 'whoami', 'id', 'uname', 'hostname', 'jq', 'true',
    'false', 'test', '[', 'md5sum', 'sha1sum', 'sha256sum', 'ps', 'free', 'uptime', 'lsblk', 'column', 'tr',
    // Windows cmd and PowerShell
    // Builtins that only change the shell's own state
    'cd', 'pushd', 'popd', 'read', 'export', 'sleep', 'seq', '[[', ':',
    'dir', 'where', 'findstr', 'get-childitem', 'gci', 'get-content', 'gc', 'get-location', 'gl', 'select-string', 'sls',
])

/** Options that make an otherwise read-only command write, delete or run other programs. */
const WRITING_OPTIONS: Record<string, RegExp> = {
    find: /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/,
    fd: /^(-x|-X|--exec|--exec-batch)$/,
    sort: /^(-[a-zA-Z]*o|--o|--c(o|$))/,
    rg: /^--(pre|hostname-bin)(=|$)/,
    tree: /^(-[a-zA-Z]*o|--output)/,
    file: /^(-[a-zA-Z]*C|--compile)/,
    date: /^(-s|--set)/,
    hostname: /^[^-]/,
}

/** Variables that change which program runs, or make a reader run another one. */
const PROGRAM_VARIABLES = /^(PATH|PATHEXT|COMSPEC|IFS|ENV|PAGER|LESS\w*|BASH\w*|SHELL\w*|LD_\w+|DYLD_\w+|GIT_\w+|RIPGREP_CONFIG_PATH)\+?=/i

/** Keywords that may precede a command in the same segment. */
const LEADING_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{'])
/** Keywords that close a block; they end up as segments of their own. */
const CLOSING_KEYWORDS = new Set(['fi', 'done', '}'])

/** Git subcommands that only read the repository. */
const READ_ONLY_GIT = new Set(['status', 'diff', 'log', 'show', 'rev-parse', 'ls-files', 'blame', 'describe', 'shortlog', 'branch', 'tag', 'remote'])

export function reviewShellCommand(command: string, platform: NodeJS.Platform = process.platform, scope?: ShellPathScope): ShellCommandReview {
    const reasons: string[] = []
    // Arithmetic $((…)) runs nothing unless it nests a substitution, which the check below still sees.
    command = command.replace(/\$\(\((?:[^()]|\([^()]*\))*\)\)/g, (match) => /\$\(|`/.test(match.slice(3)) ? match : '0')
    // Substitutions run inside quotes too, where the tokenizer does not split them.
    if (/\$\(|`|[<>]\(/.test(command)) reasons.push('it runs a command substitution')

    const script = tokenize(command, platform !== 'win32')
    const { segments, redirects } = script
    if (redirects.some((target) => !/^(\d+|\/dev\/null|nul)$/i.test(target))) reasons.push('it writes output to a file')
    if (!segments.length) reasons.push('no command was found')

    const unlisted: string[] = []
    for (const segment of segments) {
        let start = 0
        while (LEADING_KEYWORDS.has(segment[start])) start++
        const first = segment[start]
        if (first === undefined || (CLOSING_KEYWORDS.has(first) && segment.length === start + 1)) continue
        // `for NAME in WORDS` and `select` only set a variable; substitutions in WORDS are caught above.
        if (first === 'for' || first === 'select') continue
        if (first === 'case') {
            // Patterns like `a)` cannot be told apart from commands, so the whole statement asks.
            return { readOnly: false, reasons: [...reasons, 'it uses a `case` statement'] }
        }
        const variable = segment.slice(start).find((word) => PROGRAM_VARIABLES.test(word))
        if (variable && (first === 'export' || /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(first))) {
            const reason = `setting \`${variable.split(/\+?=/)[0]}\` can change which programs run`
            if (!reasons.includes(reason)) reasons.push(reason)
        }
        // Other leading NAME=value assignments only set the environment of the command.
        while (start < segment.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(segment[start])) start++
        if (start === segment.length) continue
        const reason = reviewSimpleCommand(segment.slice(start))
        if (!reason) continue
        if (typeof reason === 'string') {
            if (!reasons.includes(reason)) reasons.push(reason)
        } else if (!unlisted.includes(reason.unlisted)) unlisted.push(reason.unlisted)
    }
    if (unlisted.length) {
        const names = unlisted.map((name) => `\`${name}\``).join(', ')
        reasons.push(`${names} ${unlisted.length === 1 ? 'is' : 'are'} not on the read-only list`)
    }
    if (scope && !reasons.length) reasons.push(...reviewReadPaths(script, { ...scope, platform }))
    return { readOnly: reasons.length === 0, reasons }
}

/** A reason, or the name of a command missing from the read-only list so those can be listed together. */
function reviewSimpleCommand(argv: string[]): string | { unlisted: string } | null {
    const name = commandName(argv[0])
    const args = argv.slice(1)
    if (args.length === 1 && args[0] === '--version') return null
    if (name === 'git') return reviewGit(args)
    if (!READ_ONLY_COMMANDS.has(name)) return { unlisted: name }
    if (name === 'uniq' && args.filter((arg) => !arg.startsWith('-')).length > 1) return '`uniq` with two files writes the second one'
    const writing = WRITING_OPTIONS[name]
    const option = writing && args.find((arg) => writing.test(arg))
    return option ? `\`${name} ${option}\` can write or run other programs` : null
}

function reviewGit(args: string[]): string | { unlisted: string } | null {
    // Options before the subcommand (-C, -c) can redirect git or set an external command.
    const subcommand = args[0]
    if (!subcommand || !READ_ONLY_GIT.has(subcommand)) return { unlisted: subcommand ? `git ${subcommand}` : 'git' }
    const rest = args.slice(1)
    if (rest.some((arg) => /^--(ou|ext-diff|textconv)/.test(arg))) return `\`git ${subcommand}\` with these options can write or run other programs`
    // branch, tag and remote only read when listing.
    if ((subcommand === 'branch' || subcommand === 'tag') && rest.some((arg) => !arg.startsWith('-') || /^-(d|D|m|M|c|C|f)$|^--(delete|move|copy|force|set-upstream|unset-upstream|edit-description)/.test(arg))) {
        return `\`git ${subcommand}\` with these arguments changes the repository`
    }
    if (subcommand === 'remote' && rest.some((arg) => arg !== '-v' && arg !== '--verbose')) return '`git remote` with these arguments changes the repository'
    return null
}
