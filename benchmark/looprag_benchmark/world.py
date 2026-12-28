"""Draws the facts of one company in one language, and turns them into documents and questions.

Everything comes from a seed, so the right answer of each question is known without a model. The
two halves of the set, `tuning` and `held_out`, have other companies, towns and numbers.
"""

import random
from dataclasses import asdict, dataclass, field
from datetime import date, timedelta

from .texts import TEXTS

LANGUAGES = ("en", "pt", "es")
HALVES = ("tuning", "held_out")
#: Questions of each kind, for one language of one half.
KINDS = {"fact": 20, "table": 16, "scan": 14, "several": 16, "version": 12, "none": 12}
#: How many facts each site guide leaves out. A question about one of them has no answer.
LEFT_OUT = 2


@dataclass(frozen=True)
class Document:
    id: str
    title: str
    format: str  # md, html, docx, pdf or scan
    #: Paragraphs (`str`) and tables (`list` of rows), in order. "# x" and "## x" are headings.
    blocks: tuple


@dataclass(frozen=True)
class Question:
    id: str
    language: str
    kind: str
    text: str
    #: The reference answer. Empty when the documents do not have one.
    answer: str
    #: Each group is one thing the answer has to say, in any of its spellings.
    must_say: list[list[str]] = field(default_factory=list)
    #: The documents that hold the answer.
    documents: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class World:
    language: str
    half: str
    documents: list[Document]
    questions: list[Question]

    def as_dict(self) -> dict:
        return asdict(self)


def number(language: str, value: int) -> str:
    """1250 is 1,250 in English and 1.250 in the other two."""
    return f"{value:,}" if language == "en" else f"{value:,}".replace(",", ".")


def spellings(value: int) -> list[str]:
    return sorted({str(value), f"{value:,}", f"{value:,}".replace(",", "."), f"{value:,}".replace(",", " ")})


class Builder:
    def __init__(self, language: str, half: str):
        self.language, self.half = language, half
        self.t = TEXTS[language]
        self.random = random.Random(f"{language}/{half}")
        self.company = self.t["company"][half]
        self.towns = self.t["towns"][half]
        self.documents: list[Document] = []
        self.pools: dict[str, list[tuple]] = {kind: [] for kind in KINDS}

    def say(self, template: str, **values) -> str:
        return template.format(company=self.company, **values)

    def day(self, value: date) -> str:
        return self.t["date"].format(day=value.day, month=self.t["months"][value.month - 1], year=value.year)

    def add(self, name: str, title: str, form: str, blocks: list) -> str:
        identifier = f"{self.language}-{self.half.replace('_', '-')}-{name}"
        self.documents.append(Document(identifier, title, form, (f"# {title}", *blocks)))
        return identifier

    def ask(self, kind: str, text: str, answer: str = "", must_say=(), documents=()) -> None:
        self.pools[kind].append((text, answer, [list(group) for group in must_say], list(documents)))

    def distinct(self, low: int, high: int, count: int, step: int = 1) -> list[int]:
        return self.random.sample(range(low, high, step), count)

    def guides(self) -> None:
        size = len(self.towns)
        opening = self.distinct(0, 24, size)
        values = {
            "manager": self.random.sample(self.t["people"], size),
            "parking": self.distinct(20, 190, size),
            "visitors": self.distinct(12, 96, size, 4),
            "lunch": self.distinct(4, 19, size),
            "room": self.distinct(8, 60, size),
            "assembly": self.random.sample(self.t["assembly"], size),
            "deliveries": [f"{hour}:{minute}" for hour in (14, 15, 16, 17) for minute in ("15", "45")],
        }
        self.random.shuffle(values["deliveries"])
        self.guide_ids, self.managers, self.parking = {}, {}, {}
        for i, town in enumerate(self.towns):
            facts = {key: [picked[i]] for key, picked in values.items()}
            start = 6 * 60 + 5 * opening[i]
            facts["hours"] = [f"{m // 60:02}:{m % 60:02}" for m in (start, start + 11 * 60 + 25)]
            # The questions that join two documents need these two in every guide.
            removable = [key for key in facts if key not in ("manager", "parking")]
            left_out = set(self.random.sample(removable, LEFT_OUT))
            sentences = []
            for key in self.t["facts"]:
                statement, question = self.t["facts"][key]
                if key in left_out:
                    self.ask("none", question.format(town=town))
                else:
                    a, b = (*facts[key], "")[:2]
                    sentences.append((key, statement.format(a=a, b=b)))
            filler = self.t["guide_filler"]
            blocks = [self.say(self.t["guide_intro"], town=town)]
            for section, heading in enumerate(self.t["guide_sections"]):
                part = [text for j, (_, text) in enumerate(sentences) if j % 3 == section]
                blocks += [f"## {heading}", *part, filler[section]]
            blocks.append(filler[3])
            title = self.t["guide_title"].format(town=town)
            doc = self.add(f"guide-{i}", title, "md" if i % 2 else "html", blocks)
            self.guide_ids[town] = doc
            self.managers[town], self.parking[town] = facts["manager"][0], facts["parking"][0]
            for key, sentence in sentences:
                said = [spellings(v) if isinstance(v, int) else [v, v.lstrip("0")] for v in facts[key]]
                self.ask("fact", self.t["facts"][key][1].format(town=town), sentence, said, [doc])

    def costs(self) -> None:
        for i, town in enumerate(self.towns):
            rows = []
            for r, item in enumerate(self.t["costs_rows"]):
                low = (90, 30, 12, 20)[r]
                amounts = sorted(self.distinct(low, low * 3, 3))
                rows.append([item, *map(str, amounts)])
            blocks = [self.say(self.t["costs_intro"], town=town), [self.t["costs_header"], *rows]]
            doc = self.add(f"costs-{i}", self.t["costs_title"].format(town=town), "docx", blocks)
            for r, question in enumerate(self.t["costs_questions"]):
                for g, grade in enumerate("ABC"):
                    amount = int(rows[r][g + 1])
                    self.ask("table", question.format(town=town, grade=grade), f"{amount} euros",
                             [spellings(amount)], [doc])

    def sheets(self) -> None:
        self.models = []
        offset = 0 if self.half == "tuning" else 3
        letters = {"en": "KRTBFH", "pt": "MVXCGJ", "es": "NQWDLZ"}[self.language]
        for s, letter in enumerate(letters[offset:offset + 3]):
            base = self.random.randrange(11, 89)
            codes = [f"{letter}-{base}0", f"{letter}-{base}5", f"{letter}-{base}0X", f"{letter}-0{base}"]
            columns = [self.distinct(40, 900, 4, 5), self.distinct(3, 40, 4), self.distinct(11, 140, 4),
                       self.distinct(1000, 9000, 4, 250)]
            rows = [[code, *(number(self.language, column[i]) for column in columns)]
                    for i, code in enumerate(codes)]
            blocks = [self.say(self.t["sheet_intro"], family=letter), [self.t["sheet_header"], *rows]]
            doc = self.add(f"sheet-{s}", self.t["sheet_title"].format(family=letter), "pdf", blocks)
            self.models += codes
            for i, code in enumerate(codes):
                for c, question in enumerate(self.t["sheet_questions"]):
                    self.ask("table", question.format(model=code), f"{code}: {rows[i][c + 1]}",
                             [spellings(columns[c][i])], [doc])
            self.ask("none", self.t["none_model"].format(model=f"{letter}-{base}5X"))

    def contracts(self) -> None:
        pairs = [(town, service) for town in self.towns for service in self.t["contract_services"]]
        pairs = self.random.sample(pairs, 10)
        suppliers = self.random.sample(self.t["suppliers"], 10)
        fees = self.distinct(900, 9000, 10, 10)
        notices, penalties = self.distinct(20, 120, 10), self.distinct(45, 400, 10, 5)
        for i, (town, service) in enumerate(pairs):
            values = {"supplier": suppliers[i], "fee": fees[i], "notice": notices[i], "penalty": penalties[i]}
            shown = {k: number(self.language, v) if isinstance(v, int) else v for k, v in values.items()}
            contact = self.random.choice(self.t["people"])
            blocks = [self.say(line, town=town, service=service, contact=contact, **shown)
                      for line in self.t["contract_lines"]]
            title = self.t["contract_title"].format(number=f"{self.random.randrange(100, 999)}/{2020 + i % 6}")
            doc = self.add(f"contract-{i}", title, "scan", blocks)
            line_of = {"supplier": 0, "fee": 2, "notice": 3, "penalty": 4}
            for key, question in self.t["contract_questions"].items():
                said = spellings(values[key]) if isinstance(values[key], int) else [values[key]]
                # The first line names both parties, and only one of them is the answer.
                answer = values["supplier"] if key == "supplier" else blocks[line_of[key]]
                self.ask("scan", question.format(town=town, service=service), answer, [said], [doc])
            self.ask("none", self.t["none_contract"].format(town=town, service=service))

    def policies(self) -> None:
        ranges = {"recordings": (15, 95), "remote": (2, 16), "gifts": (15, 95),
                  "laptops": (24, 66), "training": (300, 1900), "travel": (4, 40)}
        for key, (topic, sentence, unit, question) in self.t["policies"].items():
            amounts = self.distinct(*ranges[key], 3, 10 if key == "training" else 1)
            starts = [date(year, self.random.randrange(1, 13), self.random.randrange(1, 28))
                      for year in (2021, 2023, 2025)]
            docs = []
            # The file name does not say which version is the last one.
            names = self.random.sample("abc", 3)
            for v, (amount, start) in enumerate(zip(amounts, starts, strict=True), 1):
                blocks = [self.t["policy_validity"].format(date=self.day(start))]
                if v > 1:
                    blocks.append(self.t["policy_replaces"].format(previous=v - 1))
                blocks += [sentence.format(a=number(self.language, amount)), self.say(self.t["policy_filler"])]
                docs.append(self.add(f"policy-{key}-{names[v - 1]}",
                                     self.t["policy_title"].format(topic=topic, version=v),
                                     ("md", "html", "docx")[v - 1], blocks))
            shown = [f"{number(self.language, amount)} {unit}" for amount in amounts]
            self.ask("version", self.say(self.t["policy_now"], question=question), shown[2],
                     [spellings(amounts[2])], [docs[2]])
            for v in (0, 1):
                days = (starts[v + 1] - starts[v]).days
                then = starts[v] + timedelta(days=self.random.randrange(20, days - 20))
                text = self.say(self.t["policy_then"], question=question, date=self.day(then))
                self.ask("version", text, shown[v], [spellings(amounts[v])], [docs[v]])

    def incidents(self) -> None:
        hours, numbers = self.distinct(2, 95, 16), self.distinct(1000, 9999, 16)
        docs, towns = [], []
        for i in range(16):
            town = self.towns[i % len(self.towns)]
            when = date(2025, 1, 1) + timedelta(days=self.random.randrange(330))
            text = self.t["incident_text"].format(
                date=self.day(when), model=self.random.choice(self.models), town=town, hours=hours[i],
                cause=self.random.choice(self.t["causes"]))
            title = self.t["incident_title"].format(number=numbers[i])
            docs.append(self.add(f"incident-{numbers[i]}", title, "md", [text]))
            towns.append(town)
        self.several = {"manager": [], "longer": [], "parking": []}
        for i, town in enumerate(towns):
            self.several["manager"].append((
                self.t["incident_manager"].format(number=numbers[i]), self.managers[town],
                [[self.managers[town]]], [docs[i], self.guide_ids[town]]))
        for i in range(0, 16, 2):
            first, second = (i, i + 1) if hours[i] > hours[i + 1] else (i + 1, i)
            gap = hours[first] - hours[second]
            self.several["longer"].append((
                self.t["incident_longer"].format(number=numbers[i], other=numbers[i + 1]),
                f"{numbers[first]}, +{gap} h", [spellings(numbers[first]), spellings(gap)], [docs[i], docs[i + 1]]))
        for i in range(0, 8, 2):
            pair = (self.towns[i], self.towns[(i + 3) % 8])
            total = sum(self.parking[town] for town in pair)
            self.several["parking"].append((
                self.t["parking_total"].format(town=pair[0], other=pair[1]), str(total),
                [spellings(total)], [self.guide_ids[town] for town in pair]))

    def build(self) -> World:
        self.guides()
        self.costs()
        self.sheets()
        self.contracts()
        self.policies()
        self.incidents()
        self.pools["several"] = (self.random.sample(self.several["manager"], 6)
                                 + self.random.sample(self.several["longer"], 6) + self.several["parking"])
        questions = []
        for kind, count in KINDS.items():
            for n, (text, answer, must_say, documents) in enumerate(self.random.sample(self.pools[kind], count)):
                questions.append(Question(f"{self.language}-{self.half.replace('_', '-')}-{kind}-{n:02}",
                                          self.language, kind, text, answer, must_say, documents))
        self.random.shuffle(self.documents)
        return World(self.language, self.half, self.documents, questions)


def build_world(language: str, half: str) -> World:
    return Builder(language, half).build()
