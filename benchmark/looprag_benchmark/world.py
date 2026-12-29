"""Draws the facts of one company in one language, and turns them into documents and questions.

Everything comes from a seed, so the right answer of each question is known without a model. The
parts of the set have other companies, towns and numbers. LoopRag is adjusted on `tuning` alone.
`held_out` gave the results of rc.105, so a later version is measured on `proof`.
"""

import random
from dataclasses import asdict, dataclass, field
from datetime import date, timedelta

from .texts import TEXTS

LANGUAGES = ("en", "pt", "es")
HALVES = ("tuning", "held_out", "proof")
#: Questions of each kind, for one language of one half. 20 refusals could not tell 94% from 95%.
KINDS = {"fact": 8, "table": 10, "scan": 10, "several": 14, "chain": 14, "survey": 12, "version": 12, "none": 20}
KINDS_OF = {"tuning": KINDS, "held_out": KINDS, "proof": KINDS | {"none": 40}}
#: The kinds whose answer needs two documents or more.
JOINED = ("several", "chain", "survey")
#: How many facts each site guide leaves out. A question about one of them has no answer.
LEFT_OUT = 2
CONTRACTS, AMENDED = 10, 4
#: How many incidents each site has.
INCIDENTS = (2, 3, 4, 2, 3, 2, 6, 2)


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
        self.hotel = {}
        for i, town in enumerate(self.towns):
            rows = []
            for r, item in enumerate(self.t["costs_rows"]):
                low = (90, 30, 12, 20)[r]
                amounts = sorted(self.distinct(low, low * 3, 3))
                rows.append([item, *map(str, amounts)])
            blocks = [self.say(self.t["costs_intro"], town=town), [self.t["costs_header"], *rows]]
            doc = self.add(f"costs-{i}", self.t["costs_title"].format(town=town), "docx", blocks)
            self.hotel[town] = doc, rows[0][1:]
            for r, question in enumerate(self.t["costs_questions"]):
                for g, grade in enumerate("ABC"):
                    amount = int(rows[r][g + 1])
                    self.ask("table", question.format(town=town, grade=grade), f"{amount} euros",
                             [spellings(amount)], [doc])

    def sheets(self) -> None:
        self.models, self.pressure = [], {}
        letters = {"en": ("KRT", "BFH", "NQW"), "pt": ("MVX", "CGJ", "KRT"), "es": ("NQW", "DLZ", "MVX")}
        for s, letter in enumerate(letters[self.language][HALVES.index(self.half)]):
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
                self.pressure[code] = doc, columns[1][i]
                for c, question in enumerate(self.t["sheet_questions"]):
                    self.ask("table", question.format(model=code), f"{code}: {rows[i][c + 1]}",
                             [spellings(columns[c][i])], [doc])
            self.ask("none", self.t["none_model"].format(model=f"{letter}-{base}5X"))

    def contracts(self) -> None:
        every = [(town, service) for town in self.towns for service in self.t["contract_services"]]
        pairs = self.random.sample(every, CONTRACTS)
        suppliers = self.random.sample(self.t["suppliers"], CONTRACTS)
        numbers = self.distinct(100, 999, CONTRACTS)
        fees = self.distinct(900, 9000, CONTRACTS + AMENDED, 10)
        notices, penalties = self.distinct(20, 120, CONTRACTS), self.distinct(45, 400, CONTRACTS, 5)
        for i, (town, service) in enumerate(pairs):
            values = {"supplier": suppliers[i], "fee": fees[i], "notice": notices[i], "penalty": penalties[i]}
            shown = {k: number(self.language, v) if isinstance(v, int) else v for k, v in values.items()}
            contact = self.random.choice(self.t["people"])
            blocks = [self.say(line, town=town, service=service, contact=contact, **shown)
                      for line in self.t["contract_lines"]]
            doc = self.add(f"contract-{i}", self.t["contract_title"].format(number=numbers[i]), "scan", blocks)
            line_of = {"supplier": 0, "fee": 2, "notice": 3, "penalty": 4}
            for key, question in self.t["contract_questions"].items():
                if key == "fee" and i < AMENDED:
                    self.amend(numbers[i], town, service, (fees[i], fees[CONTRACTS + i]), doc)
                    continue
                said = spellings(values[key]) if isinstance(values[key], int) else [values[key]]
                # The first line names both parties, and only one of them is the answer.
                answer = values["supplier"] if key == "supplier" else blocks[line_of[key]]
                self.ask("scan", question.format(town=town, service=service), answer, [said], [doc])
            self.ask("none", self.t["none_contract"].format(town=town, service=service))
        for town, service in self.random.sample([pair for pair in every if pair not in pairs], 10):
            self.ask("none", self.t["contract_questions"]["fee"].format(town=town, service=service))

    def amend(self, contract: int, town: str, service: str, fees: tuple[int, int], doc: str) -> None:
        """A second document changes the price of a contract, and the contract does not say so."""
        before, after = (number(self.language, fee) for fee in fees)
        start = date(2025, self.random.randrange(2, 12), self.random.randrange(1, 28))
        values = {"number": contract, "town": town, "service": service, "date": self.day(start), "fee": after}
        amendment = self.add(f"amendment-{contract}", self.t["amendment_title"].format(**values), "docx",
                             [self.say(line, **values) for line in self.t["amendment_lines"]])
        self.ask("version", self.t["amendment_now"].format(town=town, service=service), f"{after} euros",
                 [spellings(fees[1])], [amendment])
        then = self.day(start - timedelta(days=self.random.randrange(5, 30)))
        self.ask("version", self.t["amendment_then"].format(town=town, service=service, date=then),
                 f"{before} euros", [spellings(fees[0])], [doc, amendment])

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
            early = self.day(starts[0] - timedelta(days=self.random.randrange(40, 400)))
            self.ask("none", self.say(self.t["policy_then"], question=question, date=early))

    def incidents(self) -> None:
        towns = [town for town, count in zip(self.towns, INCIDENTS, strict=True) for _ in range(count)]
        self.random.shuffle(towns)
        size = len(towns)
        hours, numbers = self.distinct(2, 95, size), self.distinct(1000, 9999, size + 4)
        self.joined: dict[str, list[tuple]] = {name: [] for name in self.t["joined"]}
        docs = []
        for i, town in enumerate(towns):
            when = date(2025, 1, 1) + timedelta(days=self.random.randrange(330))
            model = self.random.choice(self.models)
            text = self.t["incident_text"].format(
                date=self.day(when), model=model, town=town, hours=hours[i],
                cause=self.random.choice(self.t["causes"]))
            title = self.t["incident_title"].format(number=numbers[i])
            docs.append(self.add(f"incident-{numbers[i]}", title, "md", [text]))
            manager, incident = self.managers[town], {"number": numbers[i]}
            self.join("manager", incident, manager, [[manager]], [docs[i], self.guide_ids[town]])
            grade = self.random.randrange(3)
            costs, amounts = self.hotel[town]
            self.join("hotel", {**incident, "grade": "ABC"[grade]}, f"{amounts[grade]} euros",
                      [spellings(int(amounts[grade]))], [docs[i], costs])
            sheet, bar = self.pressure[model]
            # A day or a duration with the same number would look like the answer.
            if str(bar) not in text:
                self.join("pressure", incident, f"{model}: {bar} bar", [spellings(bar)], [docs[i], sheet])
        for i in range(0, size, 2):
            first, second = (i, i + 1) if hours[i] > hours[i + 1] else (i + 1, i)
            gap, pair = hours[first] - hours[second], {"number": numbers[i], "other": numbers[i + 1]}
            both, manager = [docs[i], docs[i + 1]], self.managers[towns[first]]
            self.join("longer", pair, f"{numbers[first]}, +{gap} h", [spellings(numbers[first]), spellings(gap)], both)
            self.join("longer_manager", pair, f"{manager} ({numbers[first]}, {towns[first]})", [[manager]],
                      [*both, self.guide_ids[towns[first]]])
        for town in self.towns:
            there = [i for i in range(size) if towns[i] == town]
            of_town, total = [docs[i] for i in there], sum(hours[i] for i in there)
            self.join("listed", {"town": town}, ", ".join(str(numbers[i]) for i in there),
                      [spellings(numbers[i]) for i in there], of_town)
            self.join("hours", {"town": town}, f"{total} h", [spellings(total)], of_town)
        for i in range(4):
            pair = (self.towns[2 * i], self.towns[(2 * i + 3) % 8])
            total = sum(self.parking[town] for town in pair)
            self.join("parking", {"town": pair[0], "other": pair[1]}, str(total), [spellings(total)],
                      [self.guide_ids[town] for town in pair])
            four = self.random.sample(self.towns, 4)
            most = max(four, key=self.parking.get)
            self.join("most", {"towns": ", ".join(four)}, f"{most}: {self.parking[most]}",
                      [[most], spellings(self.parking[most])], [self.guide_ids[town] for town in four])
        for absent in numbers[size:]:
            self.ask("none", self.t["joined"]["manager"].format(number=absent))

    def join(self, name: str, values: dict, answer: str, must_say: list, documents: list) -> None:
        self.joined[name].append((self.t["joined"][name].format(**values), answer, must_say, documents))

    def draw(self, **counts: int) -> list[tuple]:
        return [question for name, count in counts.items() for question in self.random.sample(self.joined[name], count)]

    def build(self) -> World:
        self.guides()
        self.costs()
        self.sheets()
        self.contracts()
        self.policies()
        self.incidents()
        self.pools["several"] = self.draw(manager=5, longer=5, parking=4)
        self.pools["chain"] = self.draw(hotel=4, pressure=4, longer_manager=6)
        self.pools["survey"] = self.draw(listed=4, hours=4, most=4)
        questions = []
        for kind, count in KINDS_OF[self.half].items():
            for n, (text, answer, must_say, documents) in enumerate(self.random.sample(self.pools[kind], count)):
                questions.append(Question(f"{self.language}-{self.half.replace('_', '-')}-{kind}-{n:02}",
                                          self.language, kind, text, answer, must_say, documents))
        self.random.shuffle(self.documents)
        return World(self.language, self.half, self.documents, questions)


def build_world(language: str, half: str) -> World:
    return Builder(language, half).build()
