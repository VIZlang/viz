# VIZ for Visual Studio Code

Syntax highlighting and checking for [VIZ](https://github.com/VIZlang/viz) service and component files
(`.viz`).

## Highlighting

- **Declarations.** `type`, `contract`, `service` and `component`, with the declared name as a type.
- **Contracts.** Messages, field names and types, `queue`, `idempotent`. In a `protocol`, states and
  messages have different colors: `Idle ? Authorize -> Pending`.
- **Events.** `port?Msg` (the component receives) and `port!Msg` (the component sends) show the port,
  the direction and the message, in properties, goals, handlers and sends.
- **Properties.** The temporal words `never`, `at_most`, `precedes`, `each`, `after`, `until`,
  `respond` and `per` are colored as keywords only inside a `property`, because they are ordinary
  names everywhere else. Bound values (`cli?Login(c)`) and `_` are marked.
- **Components.** Variables, handlers (`on port?Msg(params)`), `send`, `if` / `else`, calls to
  externals, `true`, `false`, `none` and the word operators `and`, `or`, `not`.
- **Common mistakes the checker would reject**, shown as invalid: `&&` and `||` (write `and`, `or`),
  `!` in an expression (write `not`), a reserved word used as a name inside a handler, `fun` /
  `function` / `def` in a component, `on port!Msg` in a handler, and characters that are not part of
  the language, such as `&`, `|` or an accented letter in a name.
- **Editing.** `//` and `/* */` comments (toggle with the usual shortcut), bracket matching and
  colorization, auto-closing pairs and indentation after `{`.

## Checking

The extension carries the VIZ checker and runs it on the files you have open. Errors appear underlined
and in the Problems panel.

- **While you type:** syntax and type errors of a service, and of a component together with its
  service. A component is typechecked against the service's text in the editor, saved or not. The
  checker stops at the first error of a file, so at most one error per file is shown.
- **When a component is opened or saved,** or with **VIZ: Check Component**, the same check as
  `viz check service.viz component.viz` runs, in its own process:
  - **proved:** no problem, and the status bar shows `VIZ: proved`. What the proof rests on and the program does not
    say (`assumes` of `viz check`) is in its tooltip and in the **VIZ** output channel.
  - **violation:** an error where it happened. A send that breaks a property or the protocol is marked
    when the handler has a single statement that sends it; otherwise the handler is marked, with each
    candidate send listed. A runtime error is marked on its statement. A missing handler, a deadlock, an owed response or an unreachable goal is
    marked on the `component ... for ...` line. Under the error, the Problems panel lists the property
    or goal in the service and every step of the counterexample, each linked to the handler it ran
    (or to the `component` line for steps of the environment).
    The **VIZ** output channel has the full counterexample, with variables, protocol states and
    messages in flight.
  - **inconclusive or stopped:** a warning, not a verdict. The search hit the state budget
    (`viz.maxStates`) or the time limit (`viz.timeoutSeconds`).
  - **the warnings of `viz check`** come with any result, which they do not change. Each is a warning on the
    `component ... for ...` line, with the property that it names beside it.
- **Editing** a component clears its result until you save it again. Editing its service clears the
  results of its open components, and saving the service checks them again. Undoing back to the saved
  text checks again too.
- **VIZ: Check Component** on a service checks every component of that service in the same folder,
  also the ones that are not open.

### Which service a component is checked against

A component names its service: `component RoomImpl for Rooms`. The extension looks for the file in
the same folder that declares `service Rooms`, among the `.viz` files and the files with the
component's own extension. When there is none, or more than one, the component gets a note, and
**VIZ: Choose Service for This Component** lets you pick any file in the workspace that declares that
service. The choice is remembered for the workspace.

### Settings

| setting | default | meaning |
|---|---|---|
| `viz.maxStates` | `1000000` | state budget of a check run by the editor; beyond it the result is `inconclusive` |
| `viz.timeoutSeconds` | `60` | a check that runs longer is stopped, without a verdict |

The `viz` command's own state budget is much larger; the editor uses a smaller one so that a check
never takes the machine's memory.

### Which checker

The checker is compiled from `packages/vizlang/src` when the extension is built, so the extension
checks with the sources of that moment. The **VIZ** output channel names them when the extension
starts (`built from sources <hash>`). After changing the checker, build and install the extension
again.

## Install from source

The extension is not on the Marketplace yet. It needs the repository's dependencies
(`npm install` at the root) to compile the checker. Build the package and install it:

```
cd editors/vscode
npm run build
npm test
npx @vscode/vsce package --no-dependencies
code --install-extension viz-0.1.0.vsix
```

`vsce package` compiles the checker again before packaging (`vscode:prepublish`).

To try it without installing, open a window that loads it from this folder (after `npm run build`):

```
code --extensionDevelopmentPath=editors/vscode examples/payment/service.viz
```


## Colors and scopes

Colors come from your theme. To change one, use `editor.tokenColorCustomizations` with these scopes:

| element | scope |
|---|---|
| comments | `comment.line.double-slash.viz`, `comment.block.viz` |
| `type`, `contract`, `service`, `component`, `message`, `protocol`, `external`, `property`, `goal`, `faults`, `var`, `on`, `enum` | `storage.type.<word>.viz` (for example `storage.type.message.viz`; `on` is `storage.type.handler.viz`) |
| `provides`, `requires` | `storage.modifier.port.viz` |
| `queue`, `initial`, `idempotent`, `for` | `keyword.other.<word>.viz` |
| `loss`, `dup`, `reorder`, `redeliver`, `dead_letter`, `log`, in `faults` | `keyword.other.fault.viz` (`on` there is `keyword.other.on.viz`) |
| temporal words (`never`, `at_most`, `precedes`, `each`, `after`, `until`, `respond`, `per`) | `keyword.control.temporal.viz` |
| `reach`, `send`, `if` / `else` | `keyword.control.reach.viz`, `keyword.control.send.viz`, `keyword.control.conditional.viz` |
| `and`, `or`, `not` | `keyword.operator.wordlike.viz` |
| receive `?` and send `!` | `keyword.operator.direction.receive.viz`, `keyword.operator.direction.send.viz` |
| `->`, `..`, `=`, comparisons, `+` and `-` | `keyword.operator.arrow.viz`, `keyword.operator.range.viz`, `keyword.operator.assignment.viz`, `keyword.operator.comparison.viz`, `keyword.operator.arithmetic.viz` |
| type, contract, service and component names | `entity.name.type.viz`, `entity.name.type.contract.viz`, `entity.name.type.service.viz`, `entity.name.type.component.viz` |
| `int`, `bool`, `opaque` | `support.type.primitive.viz` |
| messages | `entity.name.function.message.viz` |
| externals | `entity.name.function.external.viz` |
| protocol states | `variable.other.enummember.state.viz` |
| enum values (where declared) | `variable.other.enummember.viz` |
| ports | `variable.other.port.viz` |
| property and goal names | `entity.name.label.property.viz`, `entity.name.label.goal.viz` |
| message fields | `variable.other.field.viz` |
| handler and external parameters | `variable.parameter.viz` |
| bound values in events, `_` | `variable.parameter.bind.viz`, `variable.language.wildcard.viz` |
| variables, values in expressions | `variable.other.readwrite.viz`, `variable.other.viz` |
| integers | `constant.numeric.integer.viz` |
| `true`, `false`, `none` | `constant.language.boolean.viz`, `constant.language.none.viz` |
| mistakes (see above) | `invalid.illegal.<kind>.viz`: `character`, `operator`, `reserved`, `function`, `direction` |
| keywords out of place, in a file that does not parse | `storage.type.viz`, `keyword.other.viz`, `keyword.control.viz` |

For example, to make sends stand out:

```json
"editor.tokenColorCustomizations": {
  "textMateRules": [
    { "scope": "keyword.operator.direction.send.viz", "settings": { "foreground": "#E5A000", "fontStyle": "bold" } }
  ]
}
```

## Limits

- Only the first syntax or type error of a file is shown, because the checker stops there.
- A component is paired with a service in the same folder, or with the one you choose.
- Results of components that are not open (checked with "VIZ: Check Component" on their service) stay
  in the Problems panel until they are checked again or the window is reloaded.
- The checker is the one compiled into the extension (see "Which checker").

The grammar colors a name by where it is written, not by what it refers to:

- An enum value used inside an expression (`phase == New`) has the color of a variable. It has the enum
  color only where the enum is declared.
- A property or goal ends at `;`, at `}` or at a line that starts another service member (`property`,
  `goal`, `provides`, `requires`, `external`, `faults`). A variable declaration ends at the end of its
  line.

## License

Apache-2.0, like the rest of VIZ.
