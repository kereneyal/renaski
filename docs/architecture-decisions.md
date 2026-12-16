# Representative architecture decisions

This index lists the decisions that shape the public source. Comments in the code cite some of them as `ADR` with a number; those numbers refer to a working archive that is not part of this repository.

## Decisions

| Decision | Public value |
| --- | --- |
| Built-in local database | Installation, data location, and portability |
| Separate worker and dashboard | Runtime ownership and shared state |
| Prompt fencing | AI security boundary |
| URL restrictions | SSRF and source safety |
| Secrets storage | Key handling and local fallbacks |
| Encrypted backups | Recovery and excluded secrets |
| Career Master evidence levels | Claims, targets, proposals, and gaps |
| Evidence-backed tailoring | Generated text tied to reviewed facts |
| Interview story verification | Unsupported-number checks |
| Job Discovery and provenance | Deterministic discovery and pipeline handoff |
| Assisted Apply without submission | Deliberate external-action boundary |
| Desktop allowlisted payload | Packaging and release controls |
| Desktop migration runner | Packaged upgrade behavior |
