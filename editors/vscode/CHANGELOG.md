# Changelog

## [0.1.0] - Unreleased

### Added

- Syntax highlighting for `.viz` files: declarations, contracts and protocols, events, properties and
  goals, faults, components, handlers and expressions.
- Marks as invalid what the VIZ lexer and parser reject: `&&`, `||`, `!` in expressions, reserved words
  used as names, functions in a component, a handler on `port!Msg` and characters outside the language.
- Comment toggling, bracket matching, auto-closing pairs and indentation.
- Checking with the bundled checker: syntax and type errors while you type; the result of
  `viz check` when a component is opened or saved, or with "VIZ: Check Component", with the violation
  placed on the send, handler or component that caused it and the counterexample in the Problems panel
  and the VIZ output channel.
- "VIZ: Choose Service for This Component", for a component whose service is in another folder.
- Settings `viz.maxStates` and `viz.timeoutSeconds`.
