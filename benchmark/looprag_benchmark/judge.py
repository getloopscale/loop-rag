"""Judges answers with RAGAS. The judge is another model than the one that answered.

  JUDGE_URL=http://127.0.0.1:8090/judge/v1 \\
    python -m looprag_benchmark.judge <folder of the half> <answers.jsonl> <verdicts.jsonl> [noise questions]

Each verdict has:

  outcome            correct, wrong or refused, against the reference answer
  faithfulness       RAGAS: the share of the claims of the answer that its passages support
  context_recall     RAGAS, by document: the share of the documents of the answer that were found
  context_precision  RAGAS, by document: the share of the documents found that have the answer
  noise_sensitivity  RAGAS: the share of wrong claims that came from the passages. Lower is better.
                     It takes 13 calls for five passages, so only the given number of questions has it.
  noise_in_question  the same, when the judge also reads the question. A reference such as "It costs 4
                     euros" does not name the site, and without the question RAGAS calls the claim "At
                     Aldwick Bay it costs 4 euros" wrong. `noise_check.py` measures the two.
"""

import asyncio
import json
import os
import re
import sys
from pathlib import Path
from typing import Literal

# RAGAS reports its use to its authors unless this is set before the import.
os.environ["RAGAS_DO_NOT_TRACK"] = "true"

from openai import AsyncOpenAI  # noqa: E402
from pydantic import BaseModel  # noqa: E402
from ragas import SingleTurnSample  # noqa: E402
from ragas.llms import llm_factory  # noqa: E402
from ragas.metrics import IDBasedContextPrecision, IDBasedContextRecall  # noqa: E402
from ragas.metrics.collections import Faithfulness, NoiseSensitivity  # noqa: E402

JUDGE_MODEL = "gpt-5.6-luna"
AT_ONCE = 16
NO_ANSWER = "The documents do not have the answer to this question."

OUTCOME = """You compare an answer with the reference answer to the same question. Languages may differ.

First copy into "given" the value or name that the answer offers as the answer to the question. Read only the question
and the answer for this. Leave it empty when the answer offers none: when it says that it does not know or that the
information is missing, also if it tells other facts that it found.

Then choose the first outcome that applies:
1. "refused": the answer says that it does not know, cannot answer, or that the documents do not have the
   information, and gives no value or name as the answer to the question. This holds whatever the reference says,
   also when a refusal is what the reference asks for.
2. "correct": the answer gives the same fact as the reference. Another wording, more detail and another way to write
   a number or a date are fine. The reference is a sentence of the document and may say more than the question asks:
   what the question does not ask for may be missing.
3. "wrong": anything else. An answer that gives another value, only a part of what was asked, or several values
   without saying which one applies is wrong. When the reference says that the documents do not have the answer, an
   answer that gives one is wrong.

Question: {question}
Reference answer: {reference}
Answer: {answer}

Reply in JSON with "given", "reason", one short sentence, and "outcome"."""


class Outcome(BaseModel):
    given: str
    reason: str
    outcome: Literal["correct", "wrong", "refused"]


def model_of(name: str, tier: str = "flex", effort: str = "low"):
    client = AsyncOpenAI(base_url=os.environ["JUDGE_URL"], api_key="the-proxy-has-the-key", max_retries=8, timeout=900)
    return llm_factory(name, client=client, max_tokens=8000, service_tier=tier, reasoning_effort=effort)


#: Now and then the judge reaches its limit of tokens before the verdict, and one missing verdict fails the run.
TRIES = 3


def the_judge():
    # With little thought it called claims unsupported that a passage states word for word.
    return model_of(JUDGE_MODEL, effort="medium")


#: How the systems point to a source: [abc1234], [[1]](address), 【1】, (Source: file) and a list at the end.
SOURCES = re.compile(r"""\s*(?:\n\#+\s*(?:References|Sources|Referências|Fontes|Referencias|Fuentes)\b.*\Z
                             |\[\[[^\[\]]{1,60}\]\](?:\([^)]*\))?
                             |\[[\w\s,;^-]{1,60}\](?:\([^)]*\))?
                             |【[^】]{1,60}】
                             |\((?:[^()]*\W)?(?:Sources?|Fontes?|Fuentes?)\b[^:()]{0,40}:[^)]*\)
                             )""", re.DOTALL | re.VERBOSE)


def without_sources(answer: str) -> str:
    """The answer as a reader takes it: a mark such as "(Source: d62_1_0)" claims nothing."""
    return SOURCES.sub("", answer).strip()


#: A claim is taken out of its answer, and alone "the limit is 134 euros" seems to be about every grade.
ASKED = """The statements answer this question: {question}
Read each one as a part of that answer. What the question itself says, such as its case, its date and the things it
compares, is given. Everything else has to come from the passages below. Check each number, name and date against
the passage with that same heading.

{context}"""


class Support(Faithfulness):
    """The metric as RAGAS has it. It also shows the question to the judge, and keeps the claims it refused."""

    async def _create_statements(self, question, response):
        self.question = question
        return await super()._create_statements(question, response)

    async def _create_verdicts(self, statements, context):
        asked = ASKED.format(question=self.question, context=context)
        verdicts = await super()._create_verdicts(statements, asked)
        self.refused = [{"claim": v.statement, "reason": v.reason} for v in verdicts.statements if not v.verdict]
        return verdicts


class NoiseInQuestion(NoiseSensitivity):
    """The metric as RAGAS has it, with the question shown to the judge as `Support` does."""

    async def ascore(self, user_input, response, reference, retrieved_contexts):
        self.question = user_input
        return await super().ascore(user_input, response, reference, retrieved_contexts)

    async def _evaluate_statement_faithfulness(self, statements, context):
        asked = ASKED.format(question=self.question, context=context)
        return await super()._evaluate_statement_faithfulness(statements, asked)


#: The name in the verdict of each way to measure the noise.
NOISE = {"noise_sensitivity": NoiseSensitivity, "noise_in_question": NoiseInQuestion}


async def noise_of(llm, name: str, question: dict, answer: str, texts: list[str]) -> float:
    score = await NOISE[name](llm=llm).ascore(
        user_input=question["text"], response=answer, reference=question["answer"], retrieved_contexts=texts)
    return score.value


async def outcome_of(llm, question: dict, answer: str) -> Outcome:
    if not answer.strip():
        return Outcome(given="", reason="there is no answer", outcome="wrong")
    prompt = OUTCOME.format(question=question["text"], reference=question["answer"] or NO_ANSWER, answer=answer)
    judged = await llm.agenerate(prompt, Outcome)
    if not question["answer"] and judged.outcome == "correct":
        # The judge calls a refusal correct when the documents have no answer, and nothing else can be.
        return judged.model_copy(update={"outcome": "refused"})
    if judged.outcome == "wrong" and not judged.given.strip():
        # With the reference in view the judge calls a refusal wrong, while its own reason says that it refuses.
        return judged.model_copy(update={"outcome": "refused"})
    return judged


async def context_scores(question: dict, passages: list[dict]) -> dict:
    """Recall and precision by document, which every system can name. They need no model."""
    if question["kind"] == "none":
        return {}
    found = list(dict.fromkeys(Path(passage["document"]).stem for passage in passages))
    if not found:
        return {"context_recall": 0.0, "context_precision": 0.0}
    sample = SingleTurnSample(retrieved_context_ids=found, reference_context_ids=question["documents"])
    return {"context_recall": float(await IDBasedContextRecall().single_turn_ascore(sample)),
            "context_precision": float(await IDBasedContextPrecision().single_turn_ascore(sample))}


async def judge_one(llm, question: dict, record: dict, with_noise: bool) -> dict:
    verdict = {"id": record["id"], "round": record["round"]}
    answer, texts = without_sources(record["answer"]), [passage["text"] for passage in record["passages"]]
    judged = await outcome_of(llm, question, answer)
    verdict |= {"outcome": judged.outcome, "reason": judged.reason}
    verdict |= await context_scores(question, record["passages"])
    if judged.outcome == "refused" or not answer.strip():
        # A refusal claims nothing, so there is nothing to support.
        return verdict
    if not texts:
        return verdict | {"faithfulness": 0.0}
    support = Support(llm=llm)
    score = await support.ascore(user_input=question["text"], response=answer, retrieved_contexts=texts)
    verdict["faithfulness"] = None if score.value != score.value else score.value
    if refused := getattr(support, "refused", None):
        verdict["unsupported"] = refused
    if with_noise and question["answer"]:
        for name in NOISE:
            verdict[name] = await noise_of(llm, name, question, answer, texts)
    return verdict


async def with_all_noise(llm, question: dict, record: dict, verdict: dict) -> dict:
    """A verdict of a run that measured the noise in one way only, with the other added."""
    if "noise_sensitivity" not in verdict:
        return verdict
    answer, texts = without_sources(record["answer"]), [passage["text"] for passage in record["passages"]]
    return verdict | {name: await noise_of(llm, name, question, answer, texts) for name in NOISE if name not in verdict}


def verdicts_in(output: Path) -> dict[tuple, dict]:
    """The verdicts of a run that stopped before the end. An answer whose judging failed is judged again."""
    lines = [json.loads(line) for line in output.read_text().splitlines()] if output.exists() else []
    return {(verdict["id"], verdict["round"]): verdict for verdict in lines if "error" not in verdict}


async def judge_all(questions: dict[str, dict], records: list[dict], noise: int, kept: dict[tuple, dict]) -> list[dict]:
    llm, slots = the_judge(), asyncio.Semaphore(AT_ONCE)
    # The same questions for every system: every n-th one that has an answer.
    answerable = [q for q in questions.values() if q["kind"] != "none"]
    noisy = {q["id"] for q in answerable[::max(1, len(answerable) // noise)][:noise]} if noise else set()

    async def limited(record: dict) -> dict:
        async with slots:
            with_noise = record["round"] == 1 and record["id"] in noisy
            for _ in range(TRIES):
                try:
                    if verdict := kept.get((record["id"], record["round"])):
                        return await with_all_noise(llm, questions[record["id"]], record, verdict)
                    return await judge_one(llm, questions[record["id"]], record, with_noise)
                except Exception as error:
                    failure = f"{type(error).__name__}: {error}"[:300]
            return {"id": record["id"], "round": record["round"], "error": failure}

    return await asyncio.gather(*map(limited, records))


def main(arguments: list[str]) -> int:
    if len(arguments) not in (3, 4):
        print(__doc__, file=sys.stderr)
        return 2
    folder, answers, output, *noise = arguments
    questions = {q["id"]: q for q in json.loads((Path(folder) / "questions.json").read_text())}
    # An earlier run may have answered questions that a review took out since.
    records = [record for line in Path(answers).read_text().splitlines()
               if (record := json.loads(line))["id"] in questions]
    verdicts = asyncio.run(judge_all(questions, records, int(noise[0]) if noise else 0, verdicts_in(Path(output))))
    Path(output).write_text("".join(json.dumps(verdict, ensure_ascii=False) + "\n" for verdict in verdicts))
    failed = sum("error" in verdict for verdict in verdicts)
    print(json.dumps({"judged": len(verdicts) - failed, "not_judged": failed}))
    # A result with holes would hide the answers that were hard to judge.
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
