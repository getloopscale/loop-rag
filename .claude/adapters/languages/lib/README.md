# Per-language helpers

This directory hosts language-specific helpers consumed by the engine's hooks and skills.

## `check_layer_imports.py`

A single multi-language helper (no per-language Bash wrappers — too much duplicated complexity). Lives at `core/scripts/check_layer_imports.py` and is invoked by `core/hooks/boundary-check.sh`.

Contract:

```
python3 check_layer_imports.py \
    --file <file_path> \
    --content-file <new_content_path> \
    --project-yaml <path_to_project.yaml> \
    --adapter <path_to_adapter.yaml>
```

Output:
- Empty on stdout + exit 0: no violation
- JSON on stdout + exit 2: violation, hook should block
- ERROR to stderr + exit 1: parse failure / config error, hook treats as advisory

This file is a placeholder; future per-language Bash helpers (if ever needed for performance or shell-only contexts) would live here.
