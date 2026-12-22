import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The packages React artifacts may import, bundled by
 * scripts/build-artifact-runtime.mjs and served by Cynosure itself. They hold
 * no user data, so sandboxed pages, which have no origin and no login cookie,
 * may load them.
 */
export interface ArtifactRuntime {
    directory: string
    /** Names that may be served; nothing else in the folder is. */
    files: ReadonlySet<string>
    /** File per import specifier. */
    modules: Readonly<Record<string, string>>
    tailwind: string
}

/** As registered, for the request and login guards. */
export const ARTIFACT_RUNTIME_ROUTE = '/api/artifacts/runtime/:file'

export function artifactRuntimeUrl(file: string): string {
    return ARTIFACT_RUNTIME_ROUTE.replace(':file', file)
}

// Both src/core/artifacts and dist/core/artifacts are three levels below the package.
const RUNTIME_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'dist', 'artifact-runtime')

export function readArtifactRuntime(directory: string): ArtifactRuntime | null {
    try {
        const { modules, tailwind } = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')) as Pick<ArtifactRuntime, 'modules' | 'tailwind'>
        const files = new Set(readdirSync(directory).filter((name) => name.endsWith('.js')))
        return { directory, files, modules, tailwind }
    } catch {
        return null
    }
}

let runtime: ArtifactRuntime | null | undefined

/** The bundled packages, or null when they were not built; pages then load them from the CDN. */
export function getArtifactRuntime(): ArtifactRuntime | null {
    return runtime ??= readArtifactRuntime(RUNTIME_DIR)
}
