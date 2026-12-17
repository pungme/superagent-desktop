# 2.1.26

- **Codex quota recovery:** an exhausted Codex account no longer enters the Claude model-fallback path and repeatedly restarts. It follows the account/provider quota handling instead.
- **Usage refresh after a plan change:** complete Codex usage snapshots remove windows the provider explicitly removed, while preserving any remaining exhausted weekly limit. Blocked accounts refresh usage so a changed plan can be recognized without waiting for the old reset time.

Includes 2.1.25's Antigravity automatic model-quota fallback. Superagent Control remains disabled in stable builds.
