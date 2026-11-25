"""Hosted Hermes writes use the repository while reads retain checkout aliases."""

import json
import os
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from test_memindex_provider import FakeMemIndex, client_module


REPOSITORY_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


class RepositoryProjectWritesTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.mkdtemp(prefix="hermes-repository-writes-")
        self.addCleanup(self.remove_fixture, directory)
        repository = os.path.join(directory, "inventory")
        os.makedirs(os.path.join(repository, "src"))
        self.git("init", "-q", repository)
        self.git("-C", repository, "-c", "user.email=test@example.invalid", "-c", "user.name=Test",
                 "commit", "-q", "--allow-empty", "-m", "Initialize fixture")
        worktree = os.path.join(directory, "external-checkouts", "repair-stock")
        os.makedirs(os.path.dirname(worktree))
        self.git("-C", repository, "worktree", "add", "-q", "-b", "repair-stock", worktree)
        os.makedirs(os.path.join(worktree, "src", "nested"))
        self.repository_cwd = os.path.join(repository, "src")
        self.worktree_cwd = os.path.join(worktree, "src", "nested")
        bare = os.path.join(directory, "warehouse.git")
        self.git("clone", "-q", "--bare", repository, bare)
        bare_worktree = os.path.join(directory, "external-checkouts", "repair-orders")
        self.git("-C", bare, "worktree", "add", "-q", "-b", "repair-orders", bare_worktree)
        os.makedirs(os.path.join(bare_worktree, "src", "nested"))
        self.bare_worktree_cwd = os.path.join(bare_worktree, "src", "nested")
        catalog = os.path.join(directory, "catalog")
        metadata = os.path.join(directory, "metadata", "catalog-admin")
        os.makedirs(os.path.dirname(metadata))
        self.git("init", "-q", "--separate-git-dir", metadata, catalog)
        self.git("-C", catalog, "config", "core.worktree", catalog)
        self.git("-C", catalog, "-c", "user.email=test@example.invalid", "-c", "user.name=Test",
                 "commit", "-q", "--allow-empty", "-m", "Initialize separate metadata fixture")
        catalog_worktree = os.path.join(directory, "external-checkouts", "repair-catalog")
        self.git("-C", catalog, "worktree", "add", "-q", "-b", "repair-catalog", catalog_worktree)
        os.makedirs(os.path.join(catalog_worktree, "src", "nested"))
        self.catalog_worktree_cwd = os.path.join(catalog_worktree, "src", "nested")

        self.fake = FakeMemIndex()
        self.addCleanup(self.fake.close)
        self.fake.replies["/v1/sessions/start"] = (200, {"session": {"id": "hosted-session"}})
        self.client = client_module.MemIndexClient(client_module.Config(
            "http://127.0.0.1:1", self.fake.base, "fixture-key", "configured-project",
            data_directory=self.fake.data_directory,
        ))
        self.addCleanup(self.client.close)

    @staticmethod
    def git(*args):
        subprocess.run(["git", *args], check=True, capture_output=True, timeout=15)

    @staticmethod
    def remove_fixture(directory):
        subprocess.run([
            "node", "-e", "require(process.argv[1]).removeTree(process.argv[2], process.argv[3])",
            os.path.join(REPOSITORY_ROOT, "scripts", "safe-remove.cjs"), directory, tempfile.gettempdir(),
        ], cwd=REPOSITORY_ROOT, check=True, capture_output=True, timeout=15)

    def test_session_start_writes_the_repository_from_nested_worktree_cwd(self):
        cases = ((self.repository_cwd, "inventory"), (self.worktree_cwd, "inventory"),
                 (self.bare_worktree_cwd, "warehouse"), (self.catalog_worktree_cwd, "catalog"))
        for cwd, expected in cases:
            with self.subTest(cwd=cwd):
                self.fake.requests.clear()
                self.client.record_prompt("fixture-session", cwd, "Repair stock counts")
                self.assertTrue(self.client.flush(5.0), "session write did not finish")
                starts = [request["body"] for request in self.fake.requests
                          if request["path"] == "/v1/sessions/start"]
                self.assertEqual(len(starts), 1)
                self.assertEqual(starts[0]["metadata"]["project"], expected)
                self.assertEqual(starts[0]["metadata"]["cwd"], cwd)

    def test_saved_memory_writes_the_repository_from_nested_worktree_cwd(self):
        cases = ((self.repository_cwd, "inventory"), (self.worktree_cwd, "inventory"),
                 (self.bare_worktree_cwd, "warehouse"), (self.catalog_worktree_cwd, "catalog"))
        for cwd, expected in cases:
            with self.subTest(cwd=cwd):
                self.fake.requests.clear()
                self.client.save_note("fixture-session", cwd, "Stock counts are repaired", "Stock repair", {})
                self.assertTrue(self.client.flush(5.0), "memory write did not finish")
                notes = [request["body"] for request in self.fake.requests
                         if request["path"] == "/v1/memories"]
                self.assertEqual(len(notes), 1)
                self.assertEqual(notes[0]["metadata"]["project"], expected)
                self.assertEqual(notes[0]["content"], "Stock counts are repaired")

    def test_read_key_keeps_the_worktree_alias(self):
        self.assertEqual(client_module.checkout_project(self.repository_cwd), "inventory")
        self.assertEqual(client_module.checkout_project(self.worktree_cwd), "inventory/repair-stock")

    def test_read_key_keeps_the_bare_worktree_alias(self):
        self.assertEqual(client_module.checkout_project(self.bare_worktree_cwd), "repair-orders")

    def test_read_key_keeps_the_separate_metadata_worktree_alias(self):
        self.assertEqual(client_module.checkout_project(self.catalog_worktree_cwd), "repair-catalog")

    def test_recent_context_reads_repository_and_legacy_worktree_notes(self):
        self.fake.replies["/v1/context"] = (200, {"context": "Stock repair history", "observations": []})
        cases = (
            (self.repository_cwd, [["inventory"]], [10]),
            (self.worktree_cwd, [["inventory", "inventory/repair-stock"]], [10]),
            (self.bare_worktree_cwd, [["warehouse"], ["repair-orders"]], [5, 5]),
            (self.catalog_worktree_cwd, [["catalog"], ["repair-catalog"]], [5, 5]),
        )
        for cwd, expected, limits in cases:
            with self.subTest(cwd=cwd):
                self.fake.requests.clear()
                self.assertEqual(self.client.recent_context(cwd), "Stock repair history")
                self.assertEqual([request["body"]["folderProjects"] for request in self.fake.requests], expected)
                self.assertEqual([request["body"]["limit"] for request in self.fake.requests], limits)
                self.assertTrue(all(request["path"] == "/v1/context" for request in self.fake.requests))

    def test_relevant_notes_reads_repository_and_legacy_worktree_notes(self):
        self.fake.replies["/v1/context"] = (200, {"context": "Stock repair decision", "observations": []})
        cases = (
            (self.repository_cwd, [["inventory"]], [5]),
            (self.worktree_cwd, [["inventory", "inventory/repair-stock"]], [5]),
            (self.bare_worktree_cwd, [["warehouse"], ["repair-orders"]], [3, 2]),
            (self.catalog_worktree_cwd, [["catalog"], ["repair-catalog"]], [3, 2]),
        )
        for cwd, expected, limits in cases:
            with self.subTest(cwd=cwd):
                self.fake.requests.clear()
                context = self.client.relevant_notes(cwd, "How were inventory stock counts repaired previously?")
                self.assertEqual(context, "Stock repair decision")
                self.assertEqual([request["body"]["folderProjects"] for request in self.fake.requests], expected)
                self.assertEqual([request["body"]["limit"] for request in self.fake.requests], limits)
                self.assertTrue(all(request["path"] == "/v1/context" for request in self.fake.requests))
                self.assertTrue(all(request["body"]["query"] for request in self.fake.requests))

    def test_bare_worktree_reads_both_hosted_projects_selected_by_the_last_key(self):
        def server(method, path, body, timeout=None):
            hosted_project = body["folderProjects"][-1].split("/", 1)[0]
            return json.dumps({"context": hosted_project + " history", "observations": []}).encode()

        readers = (
            ("recent", self.client.recent_context),
            ("relevant", lambda cwd: self.client.relevant_notes(cwd, "How were inventory stock counts repaired previously?")),
        )
        for name, read in readers:
            with self.subTest(reader=name), patch.object(self.client.transport, "server", side_effect=server):
                context = read(self.bare_worktree_cwd)
                self.assertIn("warehouse history", context)
                self.assertIn("repair-orders history", context)

    def test_a_failed_bare_legacy_read_preserves_the_canonical_context(self):
        def server(method, path, body, timeout=None):
            hosted_project = body["folderProjects"][-1].split("/", 1)[0]
            if hosted_project == "repair-orders":
                raise client_module.RequestFailed("legacy project is unavailable")
            return json.dumps({"context": "warehouse history", "observations": []}).encode()

        readers = (
            ("recent", self.client.recent_context),
            ("relevant", lambda cwd: self.client.relevant_notes(cwd, "How were inventory stock counts repaired previously?")),
        )
        for name, read in readers:
            with self.subTest(reader=name), patch.object(self.client.transport, "server", side_effect=server):
                self.assertEqual(read(self.bare_worktree_cwd), "warehouse history")


if __name__ == "__main__":
    unittest.main()
