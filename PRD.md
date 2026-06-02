# PRD — LoopScaleRag

## Open-source RAG Infrastructure as a Service

**Versão:** 1.0
**Produto:** LoopScaleRag
**Categoria:** RAG Infrastructure / RAG-as-a-Service / Document Intelligence for AI
**Status:** Draft estratégico para MVP competitivo
**Público-alvo inicial:** desenvolvedores, startups SaaS, empresas médias e times de IA que precisam conectar documentos e dados próprios a aplicações com LLM.

> Este documento é a visão de produto autoritativa do LoopScaleRag. Decisões de engenharia local (stack, conventions, naming) vivem no [`CLAUDE.md`](./CLAUDE.md) e podem reinterpretar prescrições deste PRD quando o contexto local exigir (ex.: §12.2 prescreve FastAPI/Python, mas a decisão local trava TypeScript/Node — ver `CLAUDE.md`).

---

# 1. Visão do Produto

LoopScaleRag é uma infraestrutura open-source para transformar documentos, arquivos e fontes de dados empresariais em conhecimento pesquisável por IA.

O produto permite que desenvolvedores criem aplicações de IA que respondem com base em dados reais, atualizados e verificáveis, reduzindo alucinações e acelerando a criação de assistentes, copilotos, busca semântica, análise documental e automações empresariais.

A proposta central é:

> **LoopScaleRag transforma dados dispersos em contexto confiável para agentes e aplicações de IA.**

Diferente de um simples banco vetorial, o LoopScaleRag entrega o pipeline completo de RAG:

1. Conectar fontes de dados.
2. Processar documentos.
3. Extrair conteúdo e metadados.
4. Dividir conteúdo em chunks inteligentes.
5. Gerar embeddings.
6. Indexar dados em múltiplas estratégias.
7. Recuperar contexto relevante.
8. Avaliar qualidade do retrieval.
9. Monitorar custo, latência, precisão e uso.
10. Entregar APIs simples para integração com qualquer aplicação de IA.

---

# 2. Problema

Criar um sistema RAG confiável em produção ainda é difícil.

Desenvolvedores geralmente precisam combinar várias ferramentas:

* parser de PDF;
* OCR;
* extractor de tabelas;
* chunker;
* gerador de embeddings;
* banco vetorial;
* indexador por palavra-chave;
* reranker;
* pipeline de ingestão;
* fila de processamento;
* sistema de permissões;
* observabilidade;
* avaliação de qualidade;
* API de retrieval;
* camada de multi-tenancy;
* lógica de atualização incremental.

Isso cria projetos frágeis, difíceis de manter e com baixa confiabilidade.

Os principais problemas atuais são:

## 2.1 Ingestão fragmentada

Empresas têm dados em vários lugares: PDFs, Google Drive, Notion, sites, Markdown, HTML, planilhas, bancos SQL, CRMs, e-mails e sistemas internos.

Sem conectores e sincronização, o RAG fica limitado a uploads manuais.

## 2.2 Parsing ruim

Muitos pipelines extraem texto de forma pobre. Tabelas, imagens, layouts complexos, PDFs escaneados e documentos com múltiplas colunas costumam gerar conteúdo quebrado.

## 2.3 Chunking genérico

Dividir documentos apenas por número de caracteres prejudica a qualidade do retrieval. Bons sistemas precisam respeitar estrutura semântica, títulos, seções, tabelas, entidades, páginas e contexto.

## 2.4 Retrieval sem avaliação

A maioria dos sistemas retorna chunks, mas não mede se os chunks eram bons.

Sem métricas de recall, precision, faithfulness, citation coverage e groundedness, o time não sabe se o RAG está melhorando ou piorando.

## 2.5 Falta de observabilidade

Times precisam entender:

* quais documentos foram usados;
* quais chunks foram recuperados;
* por que o sistema respondeu aquilo;
* qual foi a latência;
* qual foi o custo;
* se houve erro na ingestão;
* se o retrieval falhou;
* se a resposta foi gerada sem contexto suficiente.

## 2.6 Lock-in

Muitos serviços RAG-as-a-Service são fechados. O cliente fica preso à plataforma, ao preço, à infraestrutura e às decisões do fornecedor.

LoopScaleRag deve competir oferecendo uma alternativa open-source, transparente, extensível e com opção cloud gerenciada.

---

# 3. Objetivos

## 3.1 Objetivo principal

Criar uma infraestrutura RAG open-source e production-ready que permita a qualquer desenvolvedor conectar dados próprios a aplicações de IA com qualidade, segurança e observabilidade.

## 3.2 Objetivos de produto

* Reduzir o tempo para criar um RAG funcional de semanas para minutos.
* Oferecer uma API simples para ingestão, indexação e retrieval.
* Suportar documentos complexos desde o início.
* Permitir avaliação contínua da qualidade do retrieval.
* Ser open-source por padrão.
* Ter opção cloud gerenciada para empresas que não querem operar infraestrutura.
* Ser competitivo com managed RAG vendors and cloud providers e soluções internas com LangChain/LlamaIndex.

## 3.3 Objetivos técnicos

* Pipeline assíncrono de ingestão.
* Suporte multi-tenant.
* Controle de permissões por organização, projeto, coleção, documento e chunk.
* Indexação vetorial e textual.
* Retrieval híbrido.
* Reranking configurável.
* Observabilidade nativa.
* Avaliação automática de datasets de perguntas e respostas.
* SDKs para Python e TypeScript.
* Deploy self-hosted via Docker Compose e Kubernetes.

---

# 4. Não Objetivos

O LoopScaleRag não deve tentar, no MVP:

* competir como LLM provider;
* criar uma interface final de chatbot completa para todos os casos;
* substituir ferramentas como LangChain ou LlamaIndex;
* ser um CRM, helpdesk ou ferramenta de BI;
* suportar todos os conectores do mercado no primeiro release;
* prometer eliminação total de alucinações;
* criar um banco vetorial do zero.

O foco é ser a infraestrutura confiável de RAG que outras aplicações usam.

---

# 5. Posicionamento

## 5.1 Categoria

**Open-source RAG Infrastructure as a Service.**

## 5.2 Frase de posicionamento

> LoopScaleRag é a infraestrutura open-source para criar aplicações de IA que pesquisam, citam e respondem com base nos seus próprios dados.

## 5.3 Diferencial central

Serviços fechados entregam conveniência, mas criam dependência.

Frameworks open-source entregam flexibilidade, mas exigem muito trabalho para chegar em produção.

LoopScaleRag deve ocupar o meio:

> **A simplicidade de um RAG-as-a-Service com a transparência e extensibilidade de uma plataforma open-source.**

## 5.4 Promessa

Com LoopScaleRag, um desenvolvedor deve conseguir:

1. Criar uma coleção.
2. Enviar documentos.
3. Aguardar o processamento.
4. Fazer uma pergunta via API.
5. Receber chunks relevantes, citações e metadados.
6. Medir a qualidade do retrieval.
7. Integrar o resultado em qualquer agente ou aplicação.

---

# 6. Personas

## 6.1 Desenvolvedor SaaS

**Contexto:** está criando uma aplicação com IA e precisa permitir que usuários façam upload de documentos para consulta.

**Dores:**

* não quer montar pipeline RAG do zero;
* precisa de API simples;
* quer SDK em TypeScript/Python;
* precisa de multi-tenancy;
* quer evitar lock-in.

**Jobs-to-be-done:**

> Quando eu estiver criando um SaaS com IA, quero conectar os documentos dos meus clientes rapidamente, para entregar respostas confiáveis sem construir toda a infraestrutura de RAG sozinho.

---

## 6.2 CTO de empresa média

**Contexto:** quer usar IA com dados internos da empresa.

**Dores:**

* dados espalhados;
* preocupação com segurança;
* medo de alucinação;
* falta de visibilidade sobre o que a IA usou;
* equipe pequena para operar infraestrutura.

**Jobs-to-be-done:**

> Quando minha empresa usar IA com documentos internos, quero saber exatamente quais fontes foram usadas, para confiar nas respostas e reduzir risco operacional.

---

## 6.3 Time de suporte ou operações

**Contexto:** quer criar assistentes que respondem com base em manuais, políticas e documentos internos.

**Dores:**

* informações mudam com frequência;
* respostas incorretas geram retrabalho;
* documentos longos são difíceis de consultar;
* precisa de respostas com referência.

**Jobs-to-be-done:**

> Quando alguém fizer uma pergunta operacional, quero que a IA encontre o trecho certo do documento e cite a fonte, para reduzir dúvidas e retrabalho.

---

## 6.4 Engenheiro de IA / ML Engineer

**Contexto:** precisa otimizar retrieval, embeddings, chunking, reranking e avaliação.

**Dores:**

* quer controle fino;
* precisa comparar estratégias;
* precisa medir recall e precision;
* precisa reproduzir experimentos;
* precisa exportar logs e métricas.

**Jobs-to-be-done:**

> Quando eu alterar a estratégia de RAG, quero medir se a qualidade melhorou ou piorou, para tomar decisões técnicas com evidências.

---

# 7. Análise Competitiva

## 7.1 RAG vendor

RAG vendor comunica uma engine multimodal com suporte a áudio, vídeo, PDFs, imagens e texto. Seu pipeline destaca parsing, extração, refinamento, chunking, indexing e retrieval.

**Forças:**

* mensagem clara de "advanced RAG engine";
* foco em multimodalidade;
* pipeline completo;
* retrieval com filtros e reranking;
* apelo forte para produção.

**Como competir:**

* oferecer core open-source;
* entregar self-hosted real;
* pricing mais previsível;
* observabilidade mais técnica;
* avaliação nativa;
* foco em desenvolvedores e empresas que querem controle.

---

## 7.2 Unstructured

Unstructured é forte em transformar dados não estruturados em dados prontos para GenAI. Possui conectores, particionamento, enriquecimento, chunking, embeddings e extração estruturada.

**Forças:**

* parsing maduro;
* amplo suporte a tipos de arquivo;
* enriquecimento de tabelas, imagens e entidades;
* foco enterprise.

**Como competir:**

* não competir apenas em parsing;
* integrar parsers open-source e providers externos;
* focar na experiência ponta a ponta de RAG;
* oferecer retrieval, avaliação, permissões e APIs finais.

---

## 7.3 LlamaCloud / LlamaParse

LlamaIndex tem força no ecossistema de desenvolvimento RAG e oferece parsing/document intelligence para documentos complexos.

**Forças:**

* forte adoção entre desenvolvedores;
* integração com LlamaIndex;
* parsing avançado;
* bom ecossistema técnico.

**Como competir:**

* ser framework-agnostic;
* integrar com LlamaIndex, LangChain, Haystack e APIs próprias;
* oferecer produto mais completo de operação, avaliação e multi-tenancy.

---

## 7.4 Pinecone Assistant / Pinecone

Pinecone é referência em vector database e vem avançando para casos de uso de assistant, marketplace e aplicações de conhecimento.

**Forças:**

* infraestrutura vetorial madura;
* performance em escala;
* marca forte;
* muitas integrações.

**Como competir:**

* usar bancos vetoriais como backend, sem tentar substituí-los;
* oferecer abstração acima do vector database;
* permitir Postgres/pgvector, Qdrant, Weaviate, Pinecone e OpenSearch;
* focar em pipeline RAG completo.

---

## 7.5 Vectara, Nuclia, Cohere, Azure AI Search, Bedrock Knowledge Bases

Esses players competem com soluções gerenciadas, muitas vezes com foco enterprise, segurança, conectores ou integração com clouds.

**Como competir:**

* ser mais simples para devs;
* oferecer versão open-source;
* suportar deploy privado;
* ter pricing transparente;
* oferecer DX superior;
* focar em PMEs e startups que não querem complexidade enterprise.

---

# 8. Estratégia Competitiva do LoopScaleRag

LoopScaleRag deve competir em 5 pilares:

## 8.1 Open-source primeiro

O core precisa ser executável localmente.

Requisitos:

* repositório público;
* Docker Compose funcional;
* documentação clara;
* licença permissiva ou open-core bem definida;
* exemplos reais;
* SDKs;
* templates de integração.

## 8.2 Developer Experience superior

O produto precisa ser fácil de testar.

Meta:

> O desenvolvedor deve conseguir criar seu primeiro RAG em menos de 10 minutos.

Experiência desejada:

```bash
docker compose up
loopknowledge init
loopknowledge ingest ./docs
loopknowledge ask "Qual é a política de reembolso?"
```

Ou via API:

```http
POST /collections
POST /documents
POST /retrievals
```

## 8.3 Retrieval observável

Cada resposta precisa mostrar:

* chunks usados;
* score;
* fonte;
* página;
* trecho;
* metadata;
* estratégia de retrieval;
* se houve rerank;
* latência;
* custo;
* tokens estimados.

## 8.4 Avaliação nativa

LoopScaleRag precisa ter um módulo de avaliação desde cedo.

Métricas:

* recall@k;
* precision@k;
* MRR;
* NDCG;
* faithfulness;
* answer relevance;
* citation coverage;
* hallucination risk;
* context utilization;
* latency p50/p95/p99;
* custo por query.

## 8.5 Infraestrutura modular

O usuário deve poder escolher:

* provider de embeddings;
* vector database;
* reranker;
* parser;
* storage;
* LLM;
* estratégia de chunking;
* estratégia de retrieval.

LoopScaleRag deve ser opinionated no quickstart, mas flexível em produção.

---

# 9. Escopo do MVP

## 9.1 MVP deve incluir

### Core

* Organizações.
* Projetos.
* Coleções.
* Documentos.
* Chunks.
* Jobs de ingestão.
* Embeddings.
* Retrieval.
* API REST.
* SDK Python.
* SDK TypeScript.
* Dashboard inicial.
* Logs básicos.
* Métricas básicas.

### Documentos suportados no MVP

* PDF textual.
* TXT.
* Markdown.
* HTML.
* DOCX.
* CSV simples.
* JSON.
* URLs públicas.

### Fontes de dados no MVP

* Upload local.
* URL/web page.
* API.
* S3-compatible storage.
* Google Drive como primeiro conector cloud, se houver tempo.

### Estratégias de busca no MVP

* Busca vetorial.
* Busca keyword.
* Busca híbrida.
* Metadata filtering.
* Reranking opcional.
* Top-k configurável.
* Score threshold.

### Output do retrieval

Cada chamada deve retornar:

* texto do chunk;
* document_id;
* collection_id;
* metadata;
* score;
* posição;
* página/seção quando disponível;
* fonte;
* estratégia usada;
* request_id;
* trace_id.

---

# 10. Requisitos Funcionais

## RF-001 — Criar organização

O usuário deve conseguir criar uma organização para agrupar projetos e dados.

**Critérios de aceite:**

* Deve existir endpoint para criar organização.
* Organização deve possuir nome, slug e owner.
* Toda coleção e documento deve pertencer a uma organização.
* A arquitetura deve suportar multi-tenancy desde o início.

---

## RF-002 — Criar projeto

O usuário deve conseguir criar projetos dentro de uma organização.

**Critérios de aceite:**

* Projeto deve pertencer a uma organização.
* Projeto deve conter coleções.
* Projeto deve possuir API keys próprias.
* Projeto deve ter configurações de embeddings, parser, vector store e retention.

---

## RF-003 — Criar coleção

O usuário deve conseguir criar coleções de documentos.

**Critérios de aceite:**

* Coleção deve ter nome, descrição e metadata.
* Coleção deve permitir configuração de chunking.
* Coleção deve permitir configuração de embedding model.
* Coleção deve permitir busca isolada.
* Coleção deve permitir múltiplos documentos.

---

## RF-004 — Upload de documento

O usuário deve conseguir enviar documentos via API, SDK ou dashboard.

**Critérios de aceite:**

* Deve aceitar upload multipart.
* Deve aceitar URL de arquivo.
* Deve aceitar texto bruto.
* Deve registrar status inicial como `queued`.
* Deve criar job de ingestão assíncrono.
* Deve retornar `document_id` e `job_id`.

---

## RF-005 — Processamento assíncrono

O sistema deve processar documentos em background.

**Estados obrigatórios:**

* queued;
* parsing;
* extracting;
* chunking;
* embedding;
* indexing;
* completed;
* failed;
* partially_completed.

**Critérios de aceite:**

* Cada etapa deve ser registrada.
* Falhas devem ter mensagem clara.
* Deve ser possível reprocessar documento.
* Deve haver retry configurável.
* Jobs longos não devem bloquear a API.

---

## RF-006 — Parsing de documentos

O sistema deve extrair texto e estrutura de documentos.

**Critérios de aceite:**

* Deve extrair conteúdo textual.
* Deve preservar títulos quando possível.
* Deve preservar páginas quando possível.
* Deve extrair metadata básica.
* Deve permitir parser provider configurável.
* Deve armazenar versão normalizada do documento.

---

## RF-007 — Chunking configurável

O sistema deve dividir documentos em chunks.

**Estratégias mínimas:**

* fixed-size;
* recursive text splitter;
* markdown-aware;
* heading-aware;
* semantic chunking experimental.

**Critérios de aceite:**

* Chunk deve conter texto, metadata, posição e referência ao documento.
* Deve suportar overlap.
* Deve suportar tamanho máximo por tokens ou caracteres.
* Deve preservar contexto de seção.
* Deve registrar estratégia usada.

---

## RF-008 — Embeddings

O sistema deve gerar embeddings para cada chunk.

**Providers mínimos:**

* OpenAI.
* Voyage ou Cohere, se viável.
* Provider local via Ollama ou endpoint compatível.
* Futuro: Jina, Gemini, Bedrock.

**Critérios de aceite:**

* Deve registrar modelo usado.
* Deve registrar dimensão vetorial.
* Deve permitir re-embedding.
* Deve versionar embeddings.
* Deve permitir troca de provider por projeto.

---

## RF-009 — Indexação vetorial

O sistema deve indexar chunks em banco vetorial.

**Backends mínimos:**

* pgvector no MVP.
* Qdrant como opção recomendada.
* Futuro: Pinecone, Weaviate, OpenSearch.

**Critérios de aceite:**

* Deve permitir busca por similaridade.
* Deve suportar filtros por metadata.
* Deve suportar isolamento por tenant.
* Deve suportar atualização e remoção de documentos.
* Deve suportar rebuild de índice.

---

## RF-010 — Indexação keyword

O sistema deve indexar conteúdo textual para busca lexical.

**Critérios de aceite:**

* Deve suportar busca por palavra-chave.
* Deve permitir combinar resultado keyword com vector search.
* Deve retornar score lexical.
* Deve funcionar junto com metadata filtering.

---

## RF-011 — Retrieval híbrido

O usuário deve conseguir buscar contexto usando busca híbrida.

**Critérios de aceite:**

* Endpoint `POST /retrievals`.
* Parâmetros: query, collection_ids, top_k, filters, rerank, strategy.
* Estratégias: vector, keyword, hybrid.
* Deve retornar chunks ordenados.
* Deve retornar scores.
* Deve retornar metadados.
* Deve retornar trace_id.

---

## RF-012 — Reranking

O sistema deve permitir reordenar chunks recuperados.

**Critérios de aceite:**

* Rerank deve ser opcional.
* Deve ser configurável por request.
* Deve registrar provider usado.
* Deve retornar score original e score reranked.
* Deve permitir fallback caso provider falhe.

---

## RF-013 — Geração com citações

Embora o LoopScaleRag não deva ser primariamente um chatbot, ele deve oferecer endpoint opcional para gerar resposta com contexto.

**Endpoint:**

`POST /answers`

**Critérios de aceite:**

* Deve executar retrieval.
* Deve enviar contexto para LLM configurado.
* Deve gerar resposta com citações.
* Deve indicar documentos usados.
* Deve indicar quando não há contexto suficiente.
* Deve retornar nível de confiança estimado.

---

## RF-014 — Citações e evidências

Toda resposta ou retrieval deve preservar fontes.

**Critérios de aceite:**

* Cada chunk deve conter referência ao documento.
* Quando possível, deve conter página, seção, título ou URL.
* A API deve retornar `citations`.
* Deve ser possível renderizar link para a fonte original.
* Deve haver `source_snippet`.

---

## RF-015 — API Keys

O usuário deve conseguir criar e revogar API keys.

**Critérios de aceite:**

* API key por projeto.
* Permissões por escopo.
* Revogação imediata.
* Último uso registrado.
* Rate limit por chave.

---

## RF-016 — Dashboard inicial

O dashboard do MVP deve permitir:

* visualizar projetos;
* visualizar coleções;
* enviar documentos;
* acompanhar status de ingestão;
* testar retrieval;
* visualizar chunks retornados;
* visualizar logs básicos;
* visualizar uso básico.

**Critérios de aceite:**

* Deve ser útil, mas não precisa ser completo.
* Prioridade é DX, não BI avançado.
* Deve permitir copiar chamadas cURL.
* Deve mostrar exemplos de SDK.

---

## RF-017 — Logs e traces

Cada operação importante deve gerar trace.

**Critérios de aceite:**

* Todo request deve ter request_id.
* Jobs devem ter job_id.
* Retrieval deve ter trace_id.
* Deve registrar latência por etapa.
* Deve registrar erro por etapa.
* Deve registrar custo estimado quando houver uso de LLM/embedding provider.

---

## RF-018 — Avaliação de RAG

O usuário deve conseguir criar datasets de avaliação.

**Entidades:**

* evaluation_dataset;
* evaluation_question;
* expected_documents;
* expected_answer;
* run;
* metric_result.

**Critérios de aceite:**

* Deve permitir cadastrar perguntas.
* Deve permitir definir documentos esperados.
* Deve rodar avaliação de retrieval.
* Deve calcular recall@k e precision@k.
* Deve comparar runs.
* Deve mostrar regressão ou melhoria.

---

## RF-019 — Webhooks

O sistema deve emitir eventos para integrações externas.

**Eventos mínimos:**

* document.created;
* document.processing_started;
* document.completed;
* document.failed;
* collection.updated;
* evaluation.completed.

**Critérios de aceite:**

* Webhook deve ter assinatura.
* Deve ter retry.
* Deve registrar delivery status.
* Deve permitir reenvio manual.

---

## RF-020 — SDKs

SDKs oficiais devem existir para Python e TypeScript.

**Critérios de aceite:**

* Criar coleção.
* Enviar documento.
* Consultar status.
* Executar retrieval.
* Gerar resposta.
* Rodar avaliação simples.
* Exemplos reais no README.

---

# 11. Requisitos Não Funcionais

## RNF-001 — Performance

Metas iniciais:

* Retrieval p95 abaixo de 800ms sem rerank.
* Retrieval p95 abaixo de 2.5s com rerank.
* Upload deve responder em menos de 1s, sem esperar processamento.
* Processamento deve ser assíncrono.
* Sistema deve suportar documentos grandes sem travar API.

---

## RNF-002 — Escalabilidade

O sistema deve suportar crescimento por componentes:

* API horizontalmente escalável.
* Workers independentes.
* Fila de jobs.
* Storage externo.
* Vector database separado.
* Cache opcional para queries frequentes.

---

## RNF-003 — Segurança

Requisitos:

* API keys com escopo.
* Isolamento por tenant.
* Criptografia em trânsito.
* Segredos nunca expostos em logs.
* Controle de acesso por projeto.
* Rate limiting.
* Audit log para ações sensíveis.

---

## RNF-004 — Privacidade

Requisitos:

* Permitir apagar documentos.
* Permitir apagar embeddings.
* Permitir configurar retenção.
* Permitir self-hosted.
* Preparar arquitetura para LGPD/GDPR.
* Registrar consentimento e origem dos dados quando aplicável.

---

## RNF-005 — Confiabilidade

Requisitos:

* Jobs com retry.
* Dead-letter queue.
* Reprocessamento manual.
* Idempotência em uploads.
* Health checks.
* Backups do banco.
* Observabilidade de workers.

---

## RNF-006 — Extensibilidade

O sistema deve ser plugin-friendly.

Extensões previstas:

* parser provider;
* embedding provider;
* reranker provider;
* vector store provider;
* connector provider;
* chunking strategy;
* evaluation metric.

---

# 12. Arquitetura de Produto

## 12.1 Componentes principais

1. API Gateway / Public API.
2. Auth e API Key Service.
3. Tenant / Project Service.
4. Document Ingestion API.
5. Job Queue.
6. Parser Workers.
7. Chunking Workers.
8. Embedding Workers.
9. Indexing Workers.
10. Retrieval Service.
11. Reranking Service.
12. Evaluation Service.
13. Observability Service.
14. Dashboard.
15. SDKs.

---

## 12.2 Stack recomendada

> **Nota local:** este PRD prescreve a stack abaixo como referência de produto. Para o repositório `looprag` (lib pura, TypeScript/Node), as decisões reais de stack vivem em [`CLAUDE.md`](./CLAUDE.md) — não em §12.2. Em conflito, `CLAUDE.md` vence para decisões de engenharia local.

### Backend

* FastAPI.
* Pydantic.
* SQLAlchemy ou SQLModel.
* PostgreSQL.
* pgvector.
* Redis.
* Celery, Dramatiq ou RQ.
* OpenTelemetry.

### Storage

* S3-compatible storage.
* MinIO para self-hosted.
* Cloudflare R2, AWS S3 ou equivalente para cloud.

### Vector

* pgvector no MVP.
* Qdrant como opção avançada.
* Pinecone/Weaviate/OpenSearch no roadmap.

### Frontend

* Next.js ou Angular, conforme stack da plataforma LoopScale.
* TailwindCSS.
* ShadCN se Next.js.
* Dashboard focado em dev experience.

### Infra

* Docker Compose para local.
* Kubernetes para produção.
* Helm chart no roadmap.
* Terraform opcional no cloud.

---

# 13. Modelo de Dados Inicial

## Organization

Campos:

* id;
* name;
* slug;
* owner_id;
* created_at;
* updated_at.

## Project

Campos:

* id;
* organization_id;
* name;
* slug;
* default_embedding_provider;
* default_embedding_model;
* default_vector_store;
* created_at;
* updated_at.

## Collection

Campos:

* id;
* project_id;
* name;
* description;
* metadata;
* chunking_strategy;
* embedding_model;
* status;
* created_at;
* updated_at.

## Document

Campos:

* id;
* collection_id;
* source_type;
* source_uri;
* filename;
* mime_type;
* size_bytes;
* checksum;
* status;
* metadata;
* parser_provider;
* created_at;
* updated_at.

## Chunk

Campos:

* id;
* document_id;
* collection_id;
* content;
* content_hash;
* token_count;
* chunk_index;
* page_number;
* section_title;
* metadata;
* created_at.

## Embedding

Campos:

* id;
* chunk_id;
* provider;
* model;
* dimensions;
* vector;
* created_at.

## IngestionJob

Campos:

* id;
* document_id;
* status;
* current_step;
* error_message;
* started_at;
* completed_at;
* created_at.

## RetrievalTrace

Campos:

* id;
* project_id;
* query;
* strategy;
* top_k;
* filters;
* latency_ms;
* rerank_enabled;
* chunks_returned;
* created_at.

## EvaluationRun

Campos:

* id;
* project_id;
* dataset_id;
* strategy_config;
* metrics;
* created_at.

---

# 14. APIs Principais

## Criar coleção

`POST /v1/collections`

Request:

```json
{
  "name": "Central de Ajuda",
  "description": "Documentos públicos de suporte",
  "chunking_strategy": "heading_aware",
  "embedding_model": "text-embedding-3-small"
}
```

Response:

```json
{
  "id": "col_123",
  "name": "Central de Ajuda",
  "status": "active"
}
```

---

## Enviar documento

`POST /v1/documents`

Request:

```json
{
  "collection_id": "col_123",
  "source_type": "url",
  "source_uri": "https://empresa.com/docs/politica-reembolso",
  "metadata": {
    "department": "support",
    "language": "pt-BR"
  }
}
```

Response:

```json
{
  "document_id": "doc_123",
  "job_id": "job_123",
  "status": "queued"
}
```

---

## Consultar status

`GET /v1/jobs/{job_id}`

Response:

```json
{
  "job_id": "job_123",
  "status": "embedding",
  "progress": 72,
  "steps": [
    {
      "name": "parsing",
      "status": "completed"
    },
    {
      "name": "chunking",
      "status": "completed"
    },
    {
      "name": "embedding",
      "status": "running"
    }
  ]
}
```

---

## Retrieval

`POST /v1/retrievals`

Request:

```json
{
  "query": "Como funciona a política de reembolso?",
  "collection_ids": ["col_123"],
  "top_k": 8,
  "strategy": "hybrid",
  "rerank": true,
  "filters": {
    "language": "pt-BR"
  }
}
```

Response:

```json
{
  "trace_id": "trace_123",
  "results": [
    {
      "chunk_id": "chk_123",
      "document_id": "doc_123",
      "content": "O cliente pode solicitar reembolso em até 7 dias...",
      "score": 0.91,
      "rerank_score": 0.96,
      "metadata": {
        "page": 2,
        "section": "Reembolso",
        "source": "https://empresa.com/docs/politica-reembolso"
      }
    }
  ]
}
```

---

## Resposta com contexto

`POST /v1/answers`

Request:

```json
{
  "query": "Posso pedir reembolso depois de 10 dias?",
  "collection_ids": ["col_123"],
  "model": "gpt-4.1-mini",
  "include_citations": true
}
```

Response:

```json
{
  "answer": "Pelo documento encontrado, o reembolso só pode ser solicitado em até 7 dias. Portanto, depois de 10 dias, a solicitação provavelmente não se enquadra na política padrão.",
  "citations": [
    {
      "document_id": "doc_123",
      "chunk_id": "chk_123",
      "source": "https://empresa.com/docs/politica-reembolso",
      "page": 2
    }
  ],
  "confidence": "high",
  "trace_id": "trace_456"
}
```

---

# 15. Experiência do Desenvolvedor

## 15.1 Quickstart local

O quickstart deve ser extremamente simples.

```bash
git clone https://github.com/getloopscale/loopknowledge
cd loopknowledge
cp .env.example .env
docker compose up
```

Depois:

```bash
curl -X POST http://localhost:8000/v1/collections \
  -H "Authorization: Bearer local-key" \
  -d '{"name":"Minha Base"}'
```

## 15.2 SDK TypeScript

```ts
import { LoopScaleRag } from "@loopknowledge/sdk";

const client = new LoopScaleRag({
  apiKey: process.env.LOOPKNOWLEDGE_API_KEY
});

const collection = await client.collections.create({
  name: "Docs do Produto"
});

await client.documents.create({
  collectionId: collection.id,
  sourceType: "url",
  sourceUri: "https://example.com/docs"
});

const results = await client.retrievals.search({
  query: "Como faço integração?",
  collectionIds: [collection.id],
  topK: 5
});
```

## 15.3 SDK Python

```python
from loopknowledge import LoopScaleRag

client = LoopScaleRag(api_key="LOOPKNOWLEDGE_API_KEY")

collection = client.collections.create(name="Docs do Produto")

client.documents.create(
    collection_id=collection.id,
    source_type="url",
    source_uri="https://example.com/docs"
)

results = client.retrievals.search(
    query="Como faço integração?",
    collection_ids=[collection.id],
    top_k=5
)
```

---

# 16. Dashboard

## 16.1 Telas do MVP

### Tela 1 — Overview

Mostrar:

* total de documentos;
* documentos processados;
* documentos com erro;
* queries nas últimas 24h;
* latência média;
* custo estimado;
* collections ativas.

### Tela 2 — Collections

Mostrar:

* lista de coleções;
* status;
* número de documentos;
* número de chunks;
* modelo de embedding;
* última atualização.

### Tela 3 — Documents

Mostrar:

* nome do documento;
* tipo;
* status;
* progresso;
* erro, se houver;
* metadata;
* botão reprocessar;
* botão remover.

### Tela 4 — Retrieval Playground

Permitir:

* escrever pergunta;
* selecionar coleção;
* configurar top_k;
* ativar/desativar rerank;
* escolher estratégia;
* ver chunks retornados;
* ver scores;
* ver citações;
* copiar JSON da resposta.

### Tela 5 — Evaluations

Permitir:

* criar dataset;
* adicionar perguntas;
* rodar avaliação;
* comparar resultados;
* visualizar recall@k e precision@k.

### Tela 6 — API Keys

Permitir:

* criar chave;
* revogar chave;
* ver último uso;
* limitar escopos.

### Tela 7 — Logs

Mostrar:

* ingestão;
* retrieval;
* erros;
* traces;
* latência;
* request_id.

---

# 17. Métricas de Sucesso

## 17.1 Métricas de adoção

* Tempo até primeiro retrieval bem-sucedido.
* Número de projetos criados.
* Número de coleções criadas.
* Número de documentos processados.
* Número de queries por projeto.
* Conversão de visitante para usuário ativo.

## 17.2 Métricas técnicas

* Taxa de sucesso de ingestão.
* Tempo médio de processamento por MB.
* Latência p50/p95/p99 do retrieval.
* Custo médio por documento processado.
* Custo médio por query.
* Taxa de erro por provider.
* Taxa de fallback acionado.

## 17.3 Métricas de qualidade RAG

* Recall@5.
* Recall@10.
* Precision@5.
* NDCG.
* Citation coverage.
* Faithfulness.
* Context relevance.
* Answer relevance.
* Percentual de respostas "sem contexto suficiente".
* Taxa de chunks irrelevantes retornados.

## 17.4 Métricas de negócio

* Ativação de usuários.
* Projetos ativos semanais.
* Retenção semanal.
* Uso médio por organização.
* Conversão para plano pago.
* Receita por organização.
* Custo de infraestrutura por organização.

---

# 18. Diferenciais Obrigatórios para Competir

## 18.1 Citações first-class

Não basta retornar texto. O LoopScaleRag deve retornar evidências.

Cada resultado deve responder:

* de onde veio;
* por que foi retornado;
* qual score teve;
* qual página/seção originou o trecho;
* qual estratégia recuperou o chunk.

## 18.2 Evaluation first-class

A maioria dos produtos vende RAG, mas poucos tornam a qualidade visível para o usuário comum.

LoopScaleRag deve transformar avaliação em parte nativa do produto.

## 18.3 Observabilidade para RAG

O usuário deve conseguir depurar:

* pergunta;
* retrieval;
* chunks;
* rerank;
* resposta;
* custo;
* latência;
* erro;
* fonte.

## 18.4 Open-source real

O core precisa funcionar sem cloud LoopScale.

Isso cria confiança, adoção e comunidade.

## 18.5 Modularidade

LoopScaleRag não deve prender o usuário em um único modelo, vector database ou provider.

## 18.6 Multi-tenancy desde o início

SaaS builders precisam criar RAG para seus próprios clientes.

Cada cliente final pode ter documentos, permissões e coleções separadas.

## 18.7 Deploy flexível

Oferecer:

* local dev;
* self-hosted;
* cloud gerenciado;
* enterprise private deployment.

---

# 19. Roadmap

## Fase 0 — Fundação técnica

Objetivo: core funcional local.

Entregas:

* API base;
* banco relacional;
* pgvector;
* collections;
* documents;
* chunks;
* embeddings;
* retrieval vetorial;
* Docker Compose;
* README rápido.

Critério de sucesso:

* usuário consegue enviar um Markdown e fazer uma pergunta via API.

---

## Fase 1 — MVP público

Objetivo: competir como RAG API simples para devs.

Entregas:

* upload PDF, TXT, MD, HTML;
* parsing básico;
* chunking configurável;
* embeddings OpenAI;
* retrieval híbrido;
* metadata filters;
* SDK Python;
* SDK TypeScript;
* dashboard básico;
* API keys;
* logs básicos.

Critério de sucesso:

* primeiro retrieval em menos de 10 minutos.

---

## Fase 2 — Produto competitivo

Objetivo: deixar de ser demo e virar infraestrutura confiável.

Entregas:

* reranking;
* evaluation datasets;
* recall@k e precision@k;
* citations;
* answer API;
* webhooks;
* reprocessamento;
* versionamento de embeddings;
* suporte Qdrant;
* observabilidade com traces.

Critério de sucesso:

* usuário consegue medir qualidade e depurar retrieval.

---

## Fase 3 — Enterprise-ready

Objetivo: competir com RAG-as-a-Service empresariais.

Entregas:

* RBAC;
* audit logs;
* SSO;
* Google Drive;
* Notion;
* Slack;
* S3;
* OneDrive;
* permissões por documento;
* sync incremental;
* encryption at rest;
* retention policy;
* private deployment.

Critério de sucesso:

* empresa consegue usar LoopScaleRag com dados internos sensíveis.

---

## Fase 4 — Advanced RAG Engine

Objetivo: competir diretamente com engines avançadas.

Entregas:

* semantic chunking estável;
* table extraction;
* image captions;
* OCR avançado;
* multimodal retrieval;
* query rewriting;
* HyDE;
* multi-query retrieval;
* graph-enhanced retrieval;
* contextual compression;
* adaptive retrieval;
* benchmark suite;
* RAG optimizer.

Critério de sucesso:

* LoopScaleRag melhora qualidade automaticamente por dataset, caso de uso e estratégia.

---

# 20. Modelo de Monetização

## 20.1 Open-source

Gratuito para self-hosted.

Inclui:

* core API;
* ingestão básica;
* retrieval;
* pgvector;
* SDKs;
* dashboard básico;
* Docker Compose.

## 20.2 Cloud Developer

Para devs e pequenos SaaS.

Cobrança por:

* documentos processados;
* volume de storage;
* número de queries;
* embeddings gerados;
* uso de rerank;
* uso de LLM answer API.

## 20.3 Cloud Pro

Para times em produção.

Inclui:

* mais limites;
* webhooks;
* evaluations;
* traces avançados;
* múltiplos projetos;
* conectores;
* suporte prioritário.

## 20.4 Enterprise

Inclui:

* SSO;
* RBAC avançado;
* audit logs;
* VPC/private deployment;
* SLA;
* conectores customizados;
* suporte dedicado;
* compliance;
* volume pricing.

---

# 21. Riscos

## 21.1 Competir com players muito capitalizados

RAG vendors and cloud providers e cloud providers têm mais recursos.

**Mitigação:**

* foco em open-source;
* comunidade;
* DX;
* Brasil/PMEs;
* self-hosted;
* preço previsível;
* nicho de SaaS builders.

---

## 21.2 Parsing complexo demais

Parsing multimodal avançado pode consumir muito tempo.

**Mitigação:**

* começar com parsing básico;
* integrar Unstructured, Docling, MarkItDown ou parsers externos;
* criar interface de provider;
* não tentar resolver tudo internamente no MVP.

---

## 21.3 Custo de embeddings e reranking

Uso intensivo pode gerar custo alto.

**Mitigação:**

* cache;
* batch embedding;
* modelos menores;
* providers configuráveis;
* rate limit;
* estimativa de custo antes do processamento.

---

## 21.4 Qualidade inconsistente

RAG depende muito do tipo de documento e estratégia.

**Mitigação:**

* evaluation nativa;
* presets por tipo de documento;
* comparação de estratégias;
* logs claros;
* feedback loop.

---

# 22. Decisões de Produto Recomendadas

## Decisão 1

LoopScaleRag deve ser vendido como infraestrutura RAG completa, não como banco vetorial.

## Decisão 2

O MVP deve priorizar documentos textuais e PDFs antes de multimodalidade avançada.

## Decisão 3

Avaliação e observabilidade devem entrar cedo, porque são diferenciais fortes contra soluções genéricas.

## Decisão 4

O core open-source deve ser real, funcional e útil.

## Decisão 5

O produto deve ser API-first, mas com dashboard suficiente para depuração.

## Decisão 6

O LoopScaleRag deve ser multi-tenant desde o primeiro design, pois SaaS builders são um ICP estratégico.

## Decisão 7

O produto deve ser modular e provider-agnostic.

---

# 23. Critérios de Lançamento do MVP

O MVP só deve ser considerado pronto quando:

* Um usuário consegue rodar localmente via Docker Compose.
* Um usuário consegue criar uma coleção.
* Um usuário consegue enviar um PDF.
* O PDF é processado de forma assíncrona.
* O sistema gera chunks.
* O sistema gera embeddings.
* O sistema indexa os chunks.
* O usuário consegue fazer retrieval via API.
* O retorno inclui chunks, scores e metadata.
* O usuário consegue testar no dashboard.
* Há SDK Python funcional.
* Há SDK TypeScript funcional.
* Há documentação quickstart.
* Há pelo menos 3 exemplos reais:

  * chatbot com documentos;
  * busca semântica;
  * suporte com citações.

---

# 24. Resumo Executivo

LoopScaleRag deve competir com RAG-as-a-Service do mercado entregando uma combinação difícil de encontrar:

* simplicidade de API;
* core open-source;
* self-hosted real;
* pipeline completo de RAG;
* retrieval híbrido;
* citações;
* avaliação nativa;
* observabilidade;
* multi-tenancy;
* modularidade de providers;
* DX forte para desenvolvedores.

O produto não deve tentar vencer inicialmente por "ter mais features" que todos os concorrentes.

A estratégia correta é vencer por:

1. confiança;
2. transparência;
3. facilidade de integração;
4. capacidade de depuração;
5. controle de infraestrutura;
6. qualidade mensurável do RAG.

A tese do LoopScaleRag é:

> O mercado não precisa apenas de mais uma API de RAG. Precisa de uma infraestrutura aberta, observável e confiável para colocar RAG em produção com controle real.
