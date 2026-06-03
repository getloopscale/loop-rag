# Snapshot: node-llama-cpp@3.18.1 (npm)

**URL:** https://registry.npmjs.org/node-llama-cpp/latest
**Fetched:** 2026-06-03 via /discover-execute r1-3-embedders Q8

---

package name: node-llama-cpp
version: 3.18.1
license: MIT
description: "Run AI models locally on your machine with node.js bindings for llama.cpp. Enforce a JSON schema on the model output on the generation level"
primary use case: **LLM inference + structured output generation (chat/completion)**
dependencies count: 17 direct
engines (node): >=20.0.0
repository: github.com/withcatai/node-llama-cpp

---

**Rule 9 verdict:** REJECT for R1.3 (embeddings). node-llama-cpp is LLM-oriented (chat/completion); embeddings via GGUF models technically possible but not the library's primary design. Could be relevant for R3.1 (LLM provider answer API) but out-of-scope for R1.3 embedders. 17 deps + GGUF model storage complexity is unjustified for LoopScaleRag's text embedding use case.
