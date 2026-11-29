# Decisions

## Departures

1. **Rule departure — PKG-7.** First-party peers pin the exact version they support. The optional Account Kit peer supports exactly `0.11.0`, recorded in `package.json`, [the integration guide](docs/guide/account-kit.md) and `README-AGENTS.md`. Third-party peers retain caret ranges and their supported floors.
