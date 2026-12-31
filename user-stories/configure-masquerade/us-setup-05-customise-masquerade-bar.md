# US-SETUP-05 — Customise the active-mode bar

As an application developer, I want to customise the active-mode bar so that it fits the host application's interface while keeping the support mode visible.

**Status:** Operator; optional bar is enabled by default for supported single-guard authenticated HTML responses during an active mode and can be disabled or customised.
**Access:** Application developer with permission to run Ace commands and edit application configuration and assets.
**Entry:** `node ace masquerade:eject-bar`, then configure `bar.source` in `config/masquerade.ts`; programmatic rendering is also supported.
**Documentation:** [Masquerade bar guide](../../docs/guide/masquerade-bar.md).
**Source:** [EjectBarCommand](../../commands/eject_bar.ts), [bar configuration](../../src/define_config.ts), [context middleware](../../src/http/context_middleware.ts).
**Coverage:** [Eject command tests](../../tests/eject_bar_command.spec.ts), [HTTP bar tests](../../tests/http_bar.spec.ts).

## Acceptance criteria

- `masquerade:eject-bar` writes `bar.html`, `bar.css` and `bar.js` under `resources/masquerade-bar` by default. `--dir` selects a non-empty relative path within the application; absolute paths and paths escaping through a parent symlink are refused.
- Existing files are preserved by default. `--force` replaces regular files, refuses linked files, and attempts to restore prior contents if a write fails. The command prints the `bar.source` setting and production `metaFiles` pattern to apply.
- The host can set `bar: false`, configure a source folder or single HTML file, or supply `bar.render`; `source` and `render` are mutually exclusive. Custom source assets replace the built-in markup and scripts. With the bar enabled, missing or unreadable configured source fails validation at boot. Production caches loaded assets.
- A [programmatic renderer](../../docs/guide/masquerade-bar.md#programmatic-renderer) receives `render(data, ctx)`. Escape untrusted fields before including them in HTML. An empty or non-string result suppresses injection. A thrown render or source read error triggers a warning and the built-in bar.
- During an active mode, the default bar is injected into supported authenticated HTML responses. API and other non-HTML responses remain unchanged. The default `authenticated` scope includes managed raw operator pages. Set `scope: 'effective'` to exclude them. See [default behaviour](../../docs/guide/masquerade-bar.md#default-behaviour) for placement and the Exit control.

## User flow

```mermaid
flowchart TD
    P["Choose how to customise the bar"] -->|Files| A["Run node ace masquerade:eject-bar"]
    P -->|Callback| H["Provide an HTML renderer without a source"]
    H --> F
    A --> B{"Target path valid and inside application?"}
    B -->|No| X["Command reports invalid target"]
    B -->|Yes| C{"Existing files and --force omitted?"}
    C -->|Yes| Y["Command reports files and preserves them"]
    C -->|No| D["Command writes the three bar assets"]
    D --> E["Developer points bar.source at the folder and adds production metaFiles"]
    E --> F{"Configuration valid at boot?"}
    F -->|No| Z["Application startup reports the configuration error"]
    F -->|Yes| G["Open a supported page during an active mode"]
    G -->|Rendered| I["See the customised bar"]
    G -->|Read or render error| J["See the built-in bar and check the warning"]
    G -->|Empty renderer result| K["Page remains unchanged"]
```

## Code flow

Scope: Ace command through configuration handoff and request-time bar source selection.

```mermaid
flowchart TD
    A["Ace dispatches EjectBarCommand.run"] --> B["Resolve default or --dir beneath app.makePath"]
    B --> C["relativeTarget and checkTarget validate lexical and resolved parent paths"]
    C -->|Invalid or linked parent escapes root| X["Throw InvalidArgumentsException"]
    C -->|Valid| D["Inspect target directory and lstat each bar file"]
    D -->|Linked destination| X
    D -->|Existing destination without --force| E["Report refusal and set exitCode 1"]
    D -->|Writable destinations| F["mkdir and write default HTML, CSS and JS"]
    F -->|Write failure| R["Attempt reverse-order cleanup or restoration, then propagate or report collision"]
    F -->|Success| G["Print bar.source and metaFiles configuration instructions"]
    G --> H["Host configures bar.source"]
    H --> L["Boot checks options and validates enabled file source"]
    M["Host supplies bar.render instead"] --> L
    L -->|Invalid configuration| I["Application boot fails"]
    L -->|Valid| J["maybeInjectMasqueradeBar checks route, response and active mode"]
    J -->|Disabled or ineligible| N["Leave response unchanged"]
    J -->|Custom files| O["loadAssets then renderBarFragment"]
    J -->|Callback| P["Call render with renderData and ctx"]
    P -->|Empty or non-string| N
    P -->|Throws| K["Warn and render default assets"]
    O -->|Throws| K
    K --> Q["Inject fragment before body close and refresh cache headers"]
    P -->|HTML| Q
    O -->|HTML| Q
```

**Code references:** [command validation and writes](../../commands/eject_bar.ts), [bar config validation](../../src/define_config.ts), [source loading and fallback](../../src/http/bar/source_loader.ts), [runtime wiring](../../src/integration/runtime_builder.ts), [context middleware](../../src/http/context_middleware.ts), [HTML injection](../../src/http/bar/inject.ts), [bar guide](../../docs/guide/masquerade-bar.md).
