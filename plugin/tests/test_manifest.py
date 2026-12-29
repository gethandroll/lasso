"""Tests for lasso:code's manifest checks. Run: python3 -m unittest discover -s plugin/tests"""

import dataclasses
import os
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "skills", "code", "scripts"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import manifest as m  # noqa: E402
from labs import LABS  # noqa: E402  the lab files the plugin ships: node, local and host
from settings_file import settings_env  # noqa: E402


def setUpModule():
    settings = mock.patch.dict(os.environ, settings_env({"runs_in": "local"}))
    settings.start()
    unittest.addModuleCleanup(settings.stop)


ROLES = {
    "builder": SimpleNamespace(model="anthropic/claude-sonnet-5-5", writes=True, merges=True, web=False),
    "explorer": SimpleNamespace(model="anthropic/claude-sonnet-5-5", writes=True, merges=False, web=False),
    "judge": SimpleNamespace(model="anthropic/claude-opus-5-5", writes=False, merges=False, web=False),
    "researcher": SimpleNamespace(writes=True, merges=True, web=True),
    "checker": SimpleNamespace(writes=False, merges=False, web=True),
}


class Ownership(unittest.TestCase):
    def test_double_star_crosses_directories_and_star_does_not(self):
        self.assertTrue(m.owned("src/core/a/b.ts", ["src/core/**"]))
        self.assertTrue(m.owned("src/core/b.ts", ["src/**/b.ts"]))
        self.assertTrue(m.owned("b.ts", ["**/b.ts"]))
        self.assertFalse(m.owned("src/core/a/b.ts", ["src/core/*"]))
        self.assertFalse(m.owned("src/corex/b.ts", ["src/core/**"]))

    def test_a_leading_slash_means_the_worktree_root(self):
        self.assertTrue(m.owned("test/a.test.ts", ["/test/*.test.ts"]))

    def test_outside_owned_lists_only_strays(self):
        changed = ["src/a/one.ts", "src/b/two.ts", "README.md"]
        self.assertEqual(m.outside_owned(changed, ["src/a/**"]), ["src/b/two.ts", "README.md"])

    def test_overlaps_names_a_file_two_rows_own(self):
        rows = [{"id": "A", "owns": ["src/**"]}, {"id": "B", "owns": ["src/b/**"]}, {"id": "C", "owns": ["docs/**"]}]
        self.assertEqual(m.overlaps(rows, ["src/b/x.ts", "docs/y.md"]), [("src/b/x.ts", "A", "B")])


class Validate(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        for name in ("brief.md", "PLAN-s.md"):
            with open(os.path.join(self.dir.name, name), "w") as fh:
                fh.write(name)

    def manifest(self, rows, **extra):
        base = {"swarm": "s", "repo": self.dir.name, "plan": "PLAN-s.md", "base": "main", "state_dir": "scratch"}
        return {**base, "rows": rows, **extra}

    def row(self, rid, **extra):
        """A row on `node` unless it names another lab, paid as its lab is."""
        lab = extra.get("lab", "node")
        return {"id": rid, "role": "builder", "lab": "node", "worktree": f"/w/{rid}", "brief": "brief.md",
                "owns": [f"src/{rid}/**"], "credentials": LABS[lab].credentials if lab in LABS else "subscription",
                **extra}

    def problems(self, manifest):
        with self.assertRaises(m.ManifestError) as caught:
            m.validate(manifest, ROLES, LABS, self.dir.name)
        return str(caught.exception)

    def test_a_sound_manifest_passes(self):
        m.validate(self.manifest([self.row("A"), self.row("B", after=["A"])]), ROLES, LABS, self.dir.name)

    def test_a_wave_without_its_plan_document_is_refused(self):
        self.assertIn("plan not found", self.problems(self.manifest([self.row("A")], plan="PLAN-none.md")))
        self.assertIn("missing 'plan'", self.problems(self.manifest([self.row("A")], plan="")))

    def test_more_than_four_at_once_is_refused(self):
        self.assertIn("max_parallel", self.problems(self.manifest([self.row("A")], max_parallel=5)))

    def test_a_builder_must_own_files(self):
        self.assertIn("must list the files it owns", self.problems(self.manifest([self.row("A", owns=[])])))

    def test_an_explorer_needs_no_owned_files(self):
        m.validate(self.manifest([self.row("E", role="explorer", owns=[])]), ROLES, LABS, self.dir.name)

    def test_two_writers_cannot_share_a_worktree(self):
        rows = [self.row("A"), self.row("B", worktree="/w/A")]
        self.assertIn("shares a worktree", self.problems(self.manifest(rows)))

    def test_the_same_owned_pattern_twice_is_refused(self):
        rows = [self.row("A"), self.row("B", owns=["src/A/**"])]
        self.assertIn("same owned pattern", self.problems(self.manifest(rows)))

    def test_a_circle_of_waits_is_refused(self):
        rows = [self.row("A", after=["B"]), self.row("B", after=["A"])]
        self.assertIn("circle", self.problems(self.manifest(rows)))

    def test_a_manifest_for_a_newer_runner_is_refused_with_both_versions(self):
        major, *rest = m.RUNNER_VERSION.split(".")
        newer = ".".join([str(int(major) + 1), *rest])
        text = self.problems(self.manifest([self.row("A")], min_runner=newer))
        self.assertIn(newer, text)
        self.assertIn(m.RUNNER_VERSION, text)
        m.validate(self.manifest([self.row("A")], min_runner=m.RUNNER_VERSION), ROLES, LABS, self.dir.name)
        m.validate(self.manifest([self.row("A")], min_runner="0.0.1"), ROLES, LABS, self.dir.name)

    def test_an_estimate_is_hours_above_zero(self):
        m.validate(self.manifest([self.row("A", est_hours=0.5)]), ROLES, LABS, self.dir.name)
        self.assertIn("est_hours must be", self.problems(self.manifest([self.row("A", est_hours=0)])))
        self.assertIn("est_hours must be", self.problems(self.manifest([self.row("A", est_hours="1h")])))

    def pi(self, rid, **extra):
        return self.row(rid, **extra)

    def test_a_row_that_names_neither_lab_nor_runs_in_runs_on_the_plan_on_this_machine(self):
        for role, owns in (("builder", ["src/A/**"]), ("judge", []), ("explorer", [])):
            row = {k: v for k, v in self.row("A", role=role, owns=owns, credentials="subscription").items() if k != "lab"}
            with self.subTest(role=role):
                m.validate(self.manifest([row]), ROLES, LABS, self.dir.name)
                self.assertEqual(m.placement(row, LABS), ("local", "local"))
        # One that reads other worktrees can only have them on the machine itself.
        judge = {"id": "J", "role": "judge", "worktree": "/w/J", "brief": "brief.md", "reads": ["/w/E1", "/w/E2"],
                 "credentials": "subscription"}
        m.validate(self.manifest([judge]), ROLES, LABS, self.dir.name)
        self.assertEqual(m.placement(judge, LABS), ("host", "host"))

    def test_the_owners_settings_say_where_a_row_that_names_neither_runs(self):
        row = {"id": "A", "role": "builder", "credentials": "subscription"}
        with mock.patch.dict(os.environ, settings_env({"runs_in": "claude-cloud"})):
            self.assertEqual(m.placement(row, LABS), ("claude-cloud", "claude-cloud"))
            self.assertEqual(m.placement({**row, "reads": ["/w/E1"]}, LABS), ("host", "host"))
            self.assertEqual(m.placement({**row, "lab": "local"}, LABS), ("local", "local"))
        with mock.patch.dict(os.environ, settings_env({"name": "Sam"})), self.assertRaisesRegex(m.lasso_settings.SettingsError, "`runs_in`"):
            m.placement(row, LABS)

    def test_a_row_that_names_one_of_lab_and_runs_in_gets_the_other_to_match(self):
        for row, placed in (({"lab": "node"}, ("node", "cloudflare")),
                            ({"lab": "node-large"}, ("node-large", "cloudflare")),
                            ({"lab": "local"}, ("local", "local")),
                            ({"lab": "host"}, ("host", "host")),
                            ({"runs_in": "local"}, ("local", "local")),
                            ({"runs_in": "host"}, ("host", "host")),
                            ({"lab": "claude-cloud"}, ("claude-cloud", "claude-cloud")),
                            ({"runs_in": "claude-cloud"}, ("claude-cloud", "claude-cloud")),
                            ({"lab": "node", "runs_in": "local"}, ("node", "local"))):
            with self.subTest(row=row):
                self.assertEqual(m.placement(row, LABS), placed)

    def test_a_row_on_cloudflare_names_its_lab_on_the_credit(self):
        row = {k: v for k, v in self.row("A", runs_in="cloudflare").items() if k != "lab"}
        self.assertIn("A: a row on Cloudflare is paid by the API credit, so it names its lab, one on the gateway: "
                      "node-large, node-python, node", self.problems(self.manifest([row])))
        m.validate(self.manifest([self.row("B", lab="node", runs_in="cloudflare")]), ROLES, LABS, self.dir.name)

    def test_every_row_names_what_pays_for_it(self):
        for value in (None, "plan", ""):
            row = {k: v for k, v in self.row("A", lab="local", credentials=value).items() if value or k != "credentials"}
            with self.subTest(credentials=value):
                self.assertIn("A: every row names what pays for its model calls in 'credentials'",
                              self.problems(self.manifest([row])))
        m.validate(self.manifest([self.row("M", lab="local", credentials="subscription"),
                                  self.row("N", lab="node", credentials="gateway")]), ROLES, LABS, self.dir.name)

    def test_a_row_paid_otherwise_than_its_lab_is_refused(self):
        # A row that says the API credit and names no lab is on the plan's lab, so it is refused, not run on the credit.
        row = {k: v for k, v in self.row("A", credentials="gateway").items() if k != "lab"}
        self.assertIn("A: credentials says gateway, but lab local is paid by the Claude plan: name a lab paid as the "
                      "row says (node-large, node-python, node)", self.problems(self.manifest([row])))
        self.assertIn("B: credentials says subscription, but lab node is paid by the API credit: name a lab paid as "
                      "the row says (claude-cloud, host, local)",
                      self.problems(self.manifest([self.row("B", lab="node", credentials="subscription")])))

    def test_a_rows_lab_and_runs_in_are_read_and_validated(self):
        rows = [self.pi("C", lab="node"), self.pi("D", lab="node", runs_in="cloudflare"),
                self.pi("M", lab="local", runs_in="local"), self.pi("N", lab="node", runs_in="local"),
                self.pi("H", lab="host", runs_in="host"), self.row("J", role="judge", owns=[], lab="node-large")]
        m.validate(self.manifest(rows), ROLES, LABS, self.dir.name)
        self.assertIn("unknown lab 'gpu'", self.problems(self.manifest([self.pi("A", lab="gpu")])))
        self.assertIn("runs_in is one of cloudflare, local, host, claude-cloud, not 'laptop'",
                      self.problems(self.manifest([self.pi("A", lab="node", runs_in="laptop")])))

    def test_mac_is_refused_as_any_unknown_value_is(self):
        for lab in (None, "local", "node"):
            row = {k: v for k, v in self.pi("A", lab=lab, runs_in="mac").items() if v is not None}
            with self.subTest(lab=lab):
                self.assertIn("A: runs_in is one of cloudflare, local, host, claude-cloud, not 'mac'",
                              self.problems(self.manifest([row])))
        self.assertIn("A: unknown lab 'mac'", self.problems(self.manifest([self.pi("A", lab="mac")])))

    def test_a_subscription_lab_with_runs_in_cloudflare_is_refused(self):
        self.assertIn("lab local is paid by a subscription, which Cloudflare does not serve",
                      self.problems(self.manifest([self.pi("A", lab="local", runs_in="cloudflare")])))
        self.assertIn("lab host is paid by a subscription",
                      self.problems(self.manifest([self.pi("A", lab="host", runs_in="cloudflare")])))

    def test_a_lab_whose_sandbox_disagrees_with_runs_in_is_refused(self):
        for lab, runs_in, says in (("host", "local", "sandbox: host, which runs only with runs_in: host"),
                                   ("node", "host", "sandbox: container, which runs with runs_in: cloudflare "
                                                    "or local, not host"),
                                   ("claude-cloud", "local", "sandbox: session, which runs only with runs_in: claude-cloud"),
                                   ("local", "claude-cloud", "sandbox: container, which runs with runs_in: cloudflare "
                                                             "or local, not claude-cloud"),
                                   ("local", "host", "sandbox: container")):
            with self.subTest(lab=lab, runs_in=runs_in):
                self.assertIn(says, self.problems(self.manifest([self.pi("A", lab=lab, runs_in=runs_in)])))

    def test_a_cloud_session_row_is_refused_a_cap_and_folders_it_cannot_hold(self):
        m.validate(self.manifest([self.row("A", lab="claude-cloud")]), ROLES, LABS, self.dir.name)
        text = self.problems(self.manifest([self.row("A", lab="claude-cloud", budget_usd=5, reads=["/w/B"])]))
        self.assertIn("A: a cloud session has no spending cap", text)
        self.assertIn("A: a cloud session sees only its own clone", text)

    def research(self, lab, **extra):
        """A researcher and its checker, in one worktree, in `lab`."""
        return [self.row("R", role="researcher", lab=lab, worktree="/w/r", owns=["docs/r*"], **extra),
                self.row("C", role="checker", lab=lab, worktree="/w/r", owns=[], after=["R"], **extra)]

    def test_rows_that_read_the_web_run_in_a_lab_that_can(self):
        m.validate(self.manifest(self.research("claude-cloud")), ROLES, LABS, self.dir.name)
        for lab in ("node", "node-large", "node-python", "local"):
            with self.subTest(lab=lab):
                text = self.problems(self.manifest(self.research(lab)))
                self.assertIn(f"R: a researcher row reads web pages, and lab {lab} has no web tool: give it a lab "
                              "that does (claude-cloud)", text)
                self.assertIn("C: a checker row reads web pages", text)
        # Once a lab's file says it has the tool, its rows are taken.
        labs = {**LABS, "node": dataclasses.replace(LABS["node"], web=True)}
        m.validate(self.manifest(self.research("node")), ROLES, labs, self.dir.name)

    def test_the_owners_default_place_holds_a_row_that_reads_the_web_too(self):
        rows = [{k: v for k, v in row.items() if k != "lab"} for row in self.research("claude-cloud")]
        with mock.patch.dict(os.environ, settings_env({"runs_in": "claude-cloud"})):
            m.validate(self.manifest(rows), ROLES, LABS, self.dir.name)
        with mock.patch.dict(os.environ, settings_env({"runs_in": "local"})):
            self.assertIn("R: a researcher row reads web pages, and lab local has no web tool", self.problems(self.manifest(rows)))

    def test_a_host_row_whose_reads_is_null_reads_nothing(self):
        for rows in ([], self.research("claude-cloud")):
            m.validate(self.manifest([*rows, self.row("G", role="judge", lab="host", owns=[], reads=None)]), ROLES, LABS, self.dir.name)

    def test_a_researcher_no_checker_waits_for_is_refused(self):
        researcher, checker = self.research("claude-cloud")
        for rows in ([researcher], [researcher, {**checker, "after": []}], [researcher, {**checker, "role": "judge"}]):
            self.assertIn("R: a researcher row's document lands only once a checker has passed it", self.problems(self.manifest(rows)))

    def test_strangers_pages_never_reach_a_row_on_the_machine_itself(self):
        for extra in ({"lab": "host"}, {"runs_in": "host"}, {"reads": ["/w/x"]}):
            row = {**self.row("R", role="researcher", lab="host"), "lab": None, **extra}
            row = {k: v for k, v in row.items() if v is not None}
            with self.subTest(extra=extra):
                self.assertIn("R: a researcher row reads strangers' web pages, which must never reach a row that runs on "
                              "this machine itself", self.problems(self.manifest([row])))
        web = self.research("claude-cloud")
        for extra in ({"worktree": "/w/r"}, {"reads": ["/w/r/docs"]}, {"reads": ["/w"]}):
            with self.subTest(extra=extra):
                judge = self.row("J", role="judge", lab="host", owns=[], **extra)
                self.assertIn("J: runs on this machine itself and would read R's worktree",
                              self.problems(self.manifest([web[0], judge])))
        m.validate(self.manifest([*web, self.row("J", role="judge", lab="host", owns=[], reads=["/w/rest"])]),
                   ROLES, LABS, self.dir.name)

    def test_hosts_env_and_instance_are_refused_with_the_lab_file_to_put_them_in(self):
        for key, value in (("hosts", ["registry.npmjs.org"]), ("env", {"MODE": "test"}), ("instance", "standard-2")):
            with self.subTest(key=key):
                text = self.problems(self.manifest([self.pi("A", lab="node", **{key: value})]))
                self.assertIn(f"A: {key} is a lab's now, not a row's: put it in labs/node.md", text)
                text = self.problems(self.manifest([self.row("B", lab=None, **{key: value})]))
                self.assertIn(f"B: {key} is a lab's now, not a row's: put it in a lab file in labs/", text)

    def test_escalate_names_a_model(self):
        m.validate(self.manifest([self.pi("A", lab="node", escalate="anthropic/claude-opus-5-5")]),
                   ROLES, LABS, self.dir.name)
        self.assertIn("escalate names the model",
                      self.problems(self.manifest([self.pi("A", lab="node", escalate="")])))

    def test_prepare_is_a_list_of_commands_and_copy_a_list_of_paths_inside_the_repository(self):
        m.validate(self.manifest([self.row("A")], prepare=["pnpm install"], copy=[".dev.vars", "web/.env"]),
                   ROLES, LABS, self.dir.name)
        self.assertIn("prepare must be", self.problems(self.manifest([self.row("A")], prepare="pnpm install")))
        self.assertIn("copy must be", self.problems(self.manifest([self.row("A")], copy=".dev.vars")))
        for path in ("/etc/passwd", "../other/.dev.vars"):
            with self.subTest(path=path):
                self.assertIn("stays inside it", self.problems(self.manifest([self.row("A")], copy=[path])))

    def test_versions_compare_as_dotted_integers(self):
        self.assertGreater(m.version_tuple("0.10.0"), m.version_tuple("0.9.9"))
        self.assertEqual(m.version_tuple("0.3"), m.version_tuple("0.3.0"))
        self.assertIn("min_runner must be", self.problems(self.manifest([self.row("A")], min_runner="0.3-beta")))

    def test_every_problem_is_reported_at_once(self):
        rows = [self.row("A", role="nobody"), self.row("B", brief="missing.md", after=["Z"])]
        text = self.problems(self.manifest(rows))
        for part in ("unknown role", "brief not found", "not here: Z"):
            self.assertIn(part, text)


class Scheduling(unittest.TestCase):
    rows = [{"id": "E1"}, {"id": "E2"}, {"id": "J", "after": ["E1", "E2"]}]

    def test_a_row_waits_until_every_row_before_it_is_done(self):
        self.assertEqual(m.ready(self.rows, {}, {}), ["E1", "E2"])
        state = {"E1": {"status": "done"}, "E2": {"status": "running"}}
        self.assertEqual(m.ready(self.rows, state, {"E2": None}), [])
        state["E2"] = {"status": "done"}
        self.assertEqual(m.ready(self.rows, state, {}), ["J"])

    def test_an_interrupted_row_is_ready_again_and_a_failed_one_is_not(self):
        state = {"E1": {"status": "interrupted"}, "E2": {"status": "failed"}}
        self.assertEqual(m.ready(self.rows, state, {}), ["E1"])
        self.assertEqual(m.ready(self.rows, state, {"E1": None}), [])

    def test_a_failed_row_blocks_what_waits_for_it(self):
        state = {"E1": {"status": "done"}, "E2": {"status": "failed"}}
        self.assertEqual(m.ready(self.rows, state, {}), [])
        self.assertEqual(m.blocked(self.rows, state), ["J"])

    def test_state_round_trips(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(m.read_state(d), {})
            m.write_state(d, {"A": {"status": "done"}})
            self.assertEqual(m.read_state(d), {"A": {"status": "done"}})


def _bump(args):
    """In its own process: count one row up many times, as a fix round's runner writes its row."""
    state_dir, row_id, times = args
    for _ in range(times):
        m.update_row_state(state_dir, row_id, lambda e: {**e, "n": e.get("n", 0) + 1})


class SharedState(unittest.TestCase):
    def test_runners_in_separate_processes_keep_each_others_rows(self):
        import multiprocessing

        with tempfile.TemporaryDirectory() as d:
            m.write_state(d, {"done-row": {"status": "done"}})
            with multiprocessing.get_context("spawn").Pool(3) as pool:
                pool.map(_bump, [(d, "copy", 40), (d, "export", 40), (d, "removal", 40)])
            state = m.read_state(d)
            self.assertEqual(state["done-row"], {"status": "done"})
            self.assertEqual({k: state[k]["n"] for k in ("copy", "export", "removal")},
                             {"copy": 40, "export": 40, "removal": 40})


class ChangedFiles(unittest.TestCase):
    def test_commits_landing_on_a_moving_base_are_not_the_rows(self):
        import subprocess

        with tempfile.TemporaryDirectory() as d:
            run = lambda *a: subprocess.run(["git", "-C", d, *a], check=True, capture_output=True)
            run("init", "-q", "-b", "main")
            run("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "base")
            run("checkout", "-q", "-b", "row")
            open(os.path.join(d, "mine.txt"), "w").write("row")
            run("add", "mine.txt")
            run("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "row")
            run("checkout", "-q", "main")
            open(os.path.join(d, "theirs.txt"), "w").write("landed meanwhile")
            run("add", "theirs.txt")
            run("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "other")
            run("checkout", "-q", "row")
            open(os.path.join(d, "new.txt"), "w").write("uncommitted")
            self.assertEqual(m.changed_files(d, "main"), ["mine.txt", "new.txt"])


if __name__ == "__main__":
    unittest.main()
