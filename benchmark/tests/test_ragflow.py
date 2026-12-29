from looprag_benchmark.systems.ragflow import RagFlow


def test_it_waits_for_the_documents_after_the_first_page():
    rows = [{"id": str(number)} for number in range(250)]

    class Server(RagFlow):
        def __init__(self):
            pass

        def request(self, method, path, body=None, file=None):
            page = int(path.split("page=")[1].split("&")[0])
            return {"docs": rows[100 * (page - 1):100 * page]}

    assert Server().documents("d") == rows
