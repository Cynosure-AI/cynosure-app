import { callbackLogoUrl } from './oauth-callback-logo.js'

type OAuthCallbackPageVariant = 'success' | 'error' | 'warning'

type OAuthCallbackPageOptions = {
    title: string
    message: string
    detail?: string
    variant: OAuthCallbackPageVariant
    autoClose?: boolean
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

function renderAutoCloseScript(autoClose?: boolean): string {
    if (!autoClose) return ''

    return `
        <script>
            window.setTimeout(function () {
                window.close()
            }, 2200)
        </script>
    `
}

export function renderOAuthCallbackPage(options: OAuthCallbackPageOptions): string {
    const detail = options.detail
        ? `<p class="detail">${escapeHtml(options.detail)}</p>`
        : ''

    return `<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(options.title)} | Cynosure</title>
    <link rel="icon" href="${callbackLogoUrl}" type="image/webp">
    <style>
        :root {
            color-scheme: dark;
            font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
            background: #070708;
            color: #f4f2f4;
            --accent: #ff8181;
            --line: #30282d;
            --muted: #aaa0a5;
        }

        * {
            box-sizing: border-box;
        }

        body {
            min-height: 100vh;
            min-height: 100svh;
            margin: 0;
            display: grid;
            place-items: center;
            padding: 24px 16px;
            isolation: isolate;
            background: radial-gradient(ellipse at 50% 32%, #2d1018, #130b0f 45%, #070708 75%);
        }

        body::before {
            content: "";
            position: fixed;
            z-index: -1;
            inset: 0;
            background:
                linear-gradient(#ff818112 1px, transparent 1px),
                linear-gradient(90deg, #ff818112 1px, transparent 1px);
            background-size: 40px 40px;
            background-position: center;
            mask-image: radial-gradient(ellipse at center, #000, transparent 72%);
            pointer-events: none;
        }

        main {
            width: min(100%, 35rem);
            border: 1px solid var(--line);
            border-radius: 20px;
            overflow: hidden;
            background: #0d0d0f;
            box-shadow: 0 28px 80px #0009, 0 0 64px #b80f1f16;
        }

        .brand-bar {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: space-between;
            gap: 8px 16px;
            padding: 16px clamp(16px, 5vw, 28px);
            border-bottom: 1px solid var(--line);
            background: #151215;
        }

        .brand {
            display: inline-flex;
            align-items: center;
            gap: 9px;
            font-size: 15px;
            font-weight: 700;
            letter-spacing: 0.16em;
            text-transform: uppercase;
        }

        .context {
            color: var(--muted);
            font: 11px/1.5 ui-monospace, monospace;
            letter-spacing: 0.1em;
            text-transform: uppercase;
        }

        .result {
            padding: 10px clamp(16px, 6vw, 36px) 32px;
            background: radial-gradient(ellipse at 50% 0%, #30141e 0%, transparent 70%);
            text-align: center;
        }

        .is-success { --status: #34d399; }
        .is-warning { --status: #fbbf24; }
        .is-error { --status: var(--accent); }

        .status-art {
            position: relative;
            display: grid;
            place-items: center;
            max-width: 22rem;
            height: 148px;
            margin: 0 auto 6px;
            background:
                linear-gradient(90deg, transparent, #ff818144, transparent) center / 100% 1px no-repeat,
                radial-gradient(circle, transparent 51px, #ff818135 52px, transparent 53px,
                    transparent 67px, #ff818124 68px, transparent 69px);
        }

        .status-art::before,
        .status-art::after {
            content: "";
            position: absolute;
            top: 50%;
            width: 5px;
            height: 5px;
            border-radius: 50%;
            background: var(--accent);
            box-shadow: 0 0 10px #e83b3b;
            transform: translate(-50%, -50%);
        }

        .status-art::before { left: calc(50% - 112px); }
        .status-art::after { left: calc(50% + 112px); }

        .mark {
            display: grid;
            place-items: center;
            width: 76px;
            height: 76px;
            border: 1px solid color-mix(in srgb, var(--status) 36%, #1a1519);
            border-radius: 50%;
            background: radial-gradient(circle at top, color-mix(in srgb, var(--status) 25%, #141216), #141216 85%);
            color: var(--status);
            box-shadow: 0 0 24px color-mix(in srgb, var(--status) 18%, transparent);
            font-size: 32px;
            font-weight: 650;
            line-height: 1;
        }

        .is-success .mark::before {
            content: "";
            width: 15px;
            height: 26px;
            border: solid currentColor;
            border-width: 0 3px 3px 0;
            transform: translateY(-3px) rotate(45deg);
        }

        h1 {
            margin: 0;
            font-size: clamp(26px, 6vw, 36px);
            font-weight: 700;
            line-height: 1.15;
            letter-spacing: -0.035em;
            text-wrap: balance;
        }

        .message {
            max-width: 38ch;
            margin: 12px auto 0;
            color: #c2b8bd;
            font-size: 16px;
            line-height: 1.55;
            text-wrap: pretty;
        }

        .detail {
            margin: 20px 0 0;
            padding: 12px 14px;
            border: 1px solid var(--line);
            border-inline-start: 2px solid var(--status);
            border-radius: 8px;
            background: #151517;
            color: #dfdcdf;
            font: 13px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
            text-align: start;
            overflow-wrap: anywhere;
        }

        .hint {
            margin: 0;
            padding: 17px clamp(16px, 5vw, 28px);
            border-top: 1px solid var(--line);
            background: #111013;
            color: var(--muted);
            font-size: 13px;
            line-height: 1.5;
            text-align: center;
            text-wrap: pretty;
        }
    </style>
</head>
<body>
    <main class="is-${options.variant}">
        <header class="brand-bar">
            <span class="brand"><img src="${callbackLogoUrl}" alt="" width="34" height="34">Cynosure</span>
            <span class="context">MCP Authorization</span>
        </header>
        <div class="result">
            <div class="status-art" aria-hidden="true">
                <span class="mark">${options.variant === 'success' ? '' : options.variant === 'warning' ? '!' : '&times;'}</span>
            </div>
            <h1>${escapeHtml(options.title)}</h1>
            <p class="message">${escapeHtml(options.message)}</p>
            ${detail}
        </div>
        <footer>
            <p class="hint">${options.autoClose ? 'If this window stays open, you can close it and return to Cynosure.' : 'You can close this window and return to Cynosure.'}</p>
        </footer>
    </main>
    ${renderAutoCloseScript(options.autoClose)}
</body>
</html>`
}
