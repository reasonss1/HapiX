# Inactive upstream workflows

These GitHub Actions templates are retained for comparison during upstream merges.
Keep them outside `.github/workflows/`. They automate upstream signing,
publishing, AI replies, reviews and PR merges.

HapiX publishes only through the [internal release workflow](../workflows/internal-release.yml).
Its Web and relay checks are build-only. Review changes under `.github/` before
merging upstream to avoid restoring deployment, sponsorship or bot automation.
