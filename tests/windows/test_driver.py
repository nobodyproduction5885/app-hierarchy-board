"""Safety regression checks for the driver; no GUI input or application processes."""
import copy
import io
import json
import sqlite3
import tempfile
from types import SimpleNamespace
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch
import acceptance as a

class SafetyTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.root=Path(self.temp.name)
        self.cfg=self.root/"config.json"
        self.cfg.write_text(json.dumps({"evidenceRoot":str(self.root),"runId":"self-test",
            "candidate":{},"desktopData":str(self.root)}))
        self.driver=a.Driver(self.cfg)
        self.base={"boards":{"original":{"board":{"id":"original","nodes":[]},
            "history":[{"id":"old"}],"undo":[1],"redo":[]}},
            "proposals":[{"id":"p1","boardId":"original","status":"pending"}]}
        self.driver.state["baseline"]=copy.deepcopy(self.base)
    def tearDown(self):self.temp.cleanup()
    def test_existing_board_history_cannot_change(self):
        changed=copy.deepcopy(self.base);changed["boards"]["original"]["history"]=[]
        with self.assertRaisesRegex(AssertionError,"Existing board changed"):
            self.driver.preserve(changed)
    def test_existing_proposal_cannot_change(self):
        changed=copy.deepcopy(self.base);changed["proposals"][0]["status"]="approved"
        with self.assertRaisesRegex(AssertionError,"Existing proposals changed"):
            self.driver.preserve(changed)
    def test_new_board_allowed_without_old_board_changes(self):
        changed=copy.deepcopy(self.base);changed["boards"]["disposable"]={"board":{"id":"disposable"}}
        self.driver.preserve(changed)
    def test_lost_workspace_refuses_pass(self):
        with self.assertRaisesRegex(AssertionError,"Workspace vanished"):self.driver.preserve(None)
    def test_failed_preservation_cannot_record_pass(self):
        changed=copy.deepcopy(self.base);changed["boards"].clear()
        with patch("acceptance.workspace",return_value=changed),self.assertRaises(AssertionError):
            self.driver.gate("native_import",{})
        self.assertEqual(self.driver.report["gates"]["native_import"]["status"],"NOT RUN")
    def test_failure_marks_only_active_gate(self):
        self.driver.active_gate="merge_cancel"
        with patch.object(self.driver,"screenshot"),redirect_stdout(io.StringIO()):
            self.driver.fail("native",RuntimeError("selector became ambiguous"))
        self.assertEqual(self.driver.report["gates"]["merge_cancel"]["status"],"FAIL")
        self.assertEqual(self.driver.report["gates"]["merge_approve"]["status"],"NOT RUN")
        self.assertEqual(self.driver.report["failures"][0]["classification"],"UNKNOWN")
    def test_failure_does_not_leak_owner_token(self):
        with patch.object(self.driver,"screenshot"),redirect_stdout(io.StringIO()):
            self.driver.fail("connected",RuntimeError("#access="+"a"*64))
        self.assertNotIn("a"*64,json.dumps(self.driver.report))
    def test_process_id_alone_is_not_ownership(self):
        with self.assertRaises(AssertionError):
            a.Driver.process_identity({"OwnershipVerified":False,"TokenMatched":False,"ProcessId":123})
    def test_verified_flag_without_token_is_not_ownership(self):
        with self.assertRaises(AssertionError):
            a.Driver.process_identity({"OwnershipVerified":True,"TokenMatched":False,"ProcessId":123})
    def test_native_observer_does_not_create_a_focus_stealing_console(self):
        self.driver.cfg["nativeHelper"]="unused.exe"
        def fake_run(args,**kwargs):
            self.assertTrue(kwargs["creationflags"] & a.subprocess.CREATE_NO_WINDOW)
            a.write_new(args[2],{"ok":True,"result":{"checked":True}})
            return SimpleNamespace(returncode=0)
        with patch("acceptance.subprocess.run",side_effect=fake_run):
            self.assertEqual(self.driver.native("windows"),{"checked":True})
    def test_receipt_is_not_overwritten(self):
        p=self.root/"receipt.json";a.write_new(p,{"first":True})
        with self.assertRaises(FileExistsError):a.write_new(p,{"second":True})
        self.assertEqual(a.read_json(p),{"first":True})
    def test_read_only_workspace_observer(self):
        p=self.root/"workspace.sqlite";con=sqlite3.connect(p)
        con.execute("CREATE TABLE workspace(id INTEGER PRIMARY KEY,payload TEXT)")
        con.execute("INSERT INTO workspace VALUES(1,?)",(json.dumps(self.base),));con.commit();con.close()
        before=p.read_bytes()
        self.assertEqual(a.workspace(p),self.base)
        self.assertEqual(p.read_bytes(),before)
    def test_missing_observation_does_not_create_database(self):
        p=self.root/"absent.sqlite"
        self.assertIsNone(a.workspace(p));self.assertFalse(p.exists())
    def test_undo_comparison_uses_stable_node_ids(self):
        board={"nodes":[{"id":"b","parentId":"a"},{"id":"a","parentId":None}],
            "layout":{"a":{"x":1}},"revision":1,"updatedAt":"before"}
        restored=copy.deepcopy(board);restored["nodes"].reverse()
        restored.update(revision=2,updatedAt="after")
        self.assertEqual(a.Driver.board_content(board),a.Driver.board_content(restored))
        restored["nodes"][0]["parentId"]="wrong"
        self.assertNotEqual(a.Driver.board_content(board),a.Driver.board_content(restored))



class ConnectedAccessibilityLocatorSafetyTests(unittest.TestCase):
    def setUp(self):
        root=Path(__file__).resolve().parent
        self.connected=(root/"connected.py").read_text(encoding="utf-8-sig")
        self.workspace=(root.parent.parent/"react"/"Workspace.tsx").read_text(encoding="utf-8-sig")

    def test_connected_fixture_matches_react_region_and_table_names(self):
        self.assertIn('aria-label="Hierarchy List"',self.workspace)
        self.assertIn('<caption className="sr-only">Nodes in structural hierarchy order</caption>',self.workspace)
        self.assertIn('get_by_role("region",name="Hierarchy List",exact=True)',self.connected)
        self.assertIn('get_by_role("table",name="Nodes in structural hierarchy order",exact=True)',self.connected)
        self.assertNotIn('get_by_role("table",name="Hierarchy list")',self.connected)

class ConnectedPathTokenSafetyTests(unittest.TestCase):
    def setUp(self):
        root=Path(__file__).resolve().parent
        self.observe=(root/"Observe-Ownership.ps1").read_text(encoding="utf-8-sig")
        self.start=(root/"Start-ConnectedConsole.ps1").read_text(encoding="utf-8-sig")

    def test_connected_ownership_accepts_only_two_canonical_separator_forms(self):
        for source in (self.observe,self.start):
            self.assertIn("function Get-WindowsPathTokenVariants",source)
            self.assertIn("[IO.Path]::GetFullPath($Path)",source)
            self.assertIn("$Backslash=$Resolved.Replace('/','\\')",source)
            self.assertIn("$Forward=$Backslash.Replace('\\','/')",source)
            self.assertIn("@($Backslash,$Forward)|Select-Object -Unique",source)
            self.assertIn("Get-NwOwnedProcess -CommandLineToken $_",source)

    def test_connected_runtime_matching_keeps_exact_node_executable_filter(self):
        self.assertIn("Where-Object {$_.ExecutablePath -eq $Config.nodePath}",self.observe)
        self.assertIn("Where-Object {$_.ExecutablePath -eq $Config.nodePath}",self.start)
        self.assertNotIn("Get-NwOwnedProcess -CommandLineToken $DataPath|",self.observe)
        self.assertNotIn("Get-NwOwnedProcess -CommandLineToken $Config.connectedData|",self.start)

class ConsoleSafetyTests(unittest.TestCase):
    def setUp(self):
        import connected as c
        self.c=c
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name)
        self.config=self.root/"config.json"
        self.config.write_text(json.dumps({"evidenceRoot":str(self.root),"runId":"console-test","candidate":{},"desktopData":str(self.root)}))
        self.d=a.Driver(self.config)
        self.identity={"pid":42,"exe":"C:/pwsh.exe","startedUtc":"2026-09-21T18:00:00Z"}
        self.spec={"runId":"console-test","cycleId":"cycle-1","releaseToken":"private-token",
            "hostScript":"C:/Connected-Host.ps1","idlePrompt":"HB-TEST[test]> ","idlePath":str(self.root/"idle.json"),"releasePath":str(self.root/"release.json")}
        self.specpath=self.root/"spec.json";a.write_new(self.specpath,self.spec)
        self.host={"ProcessId":42,"ExecutablePath":"C:/pwsh.exe","CreationTimeUtc":self.identity["startedUtc"],
            "OwnershipVerified":True,"TokenMatched":True,"CommandLine":str(self.specpath)+" C:/Connected-Host.ps1"}
        self.receipt=self.root/"host.json";a.write_new(self.receipt,{"runId":"console-test","specPath":str(self.specpath),"host":self.host})
        self.d.state.update(connectedHostReceipt=str(self.receipt),ctrlCVerifiedCycle="cycle-1",connectedConsoleWindow=100)
        a.write_new(self.spec["idlePath"],{"runId":"console-test","cycleId":"cycle-1","identity":self.identity,"state":"idle","prompt":self.spec["idlePrompt"]})
        self.own={"owned":[],"listeners":[],"descriptorPresent":False,"hosts":[self.host]}
        self.gone={**self.own,"hosts":[]}
    def tearDown(self):self.temp.cleanup()
    def test_reused_pid_rejected_before_release(self):
        changed=copy.deepcopy(self.own);changed["hosts"][0]["CreationTimeUtc"]="2026-09-21T19:00:00Z"
        with patch.object(self.d,"ownership",return_value=changed),self.assertRaisesRegex(AssertionError,"creation drift"):
            self.c.release_host(self.d)
        self.assertFalse(Path(self.spec["releasePath"]).exists())
    def test_foreign_shell_control_path_rejected(self):
        changed=copy.deepcopy(self.own);changed["hosts"][0]["CommandLine"]="C:/foreign/session"
        with patch.object(self.d,"ownership",return_value=changed),self.assertRaisesRegex(AssertionError,"control identity"):
            self.c.release_host(self.d)
        self.assertFalse(Path(self.spec["releasePath"]).exists())
    def test_foreign_console_member_preserved(self):
        with patch.object(self.d,"ownership",return_value=self.own),patch.object(self.d,"native",side_effect=RuntimeError("foreign member")),self.assertRaises(RuntimeError):
            self.c.release_host(self.d)
        self.assertFalse(Path(self.spec["releasePath"]).exists())
    def test_release_requires_prior_ctrl_c_assertion(self):
        self.d.state.pop("ctrlCVerifiedCycle")
        with patch.object(self.d,"ownership",return_value=self.own),self.assertRaisesRegex(AssertionError,"must precede"):
            self.c.release_host(self.d)
        self.assertFalse(Path(self.spec["releasePath"]).exists())
    def test_release_after_idle_and_survival_proof(self):
        calls=[]
        def native(action,**kw):
            calls.append(action)
            self.assertFalse(Path(self.spec["releasePath"]).exists())
            return {"idleMembershipVerified":True,"consoleWindow":100,"exitCommandSent":True,"gone":True}
        with patch.object(self.d,"ownership",side_effect=[self.own,self.own,self.gone]),patch.object(self.d,"native",side_effect=native):
            result=self.c.release_host(self.d)
        self.assertEqual(calls,["consoleInspectIdle","consoleInspectIdle","consoleExitIdle","consoleWindowGone"])
        self.assertEqual(result["remainingOwnedConsoles"],0)
        self.assertTrue(result["shellExitedAfterCtrlCAssertion"])
        self.assertFalse(result["windowOrTabCloseUsed"])
        self.assertIsNone(self.d.state["connectedHostReceipt"])
    def test_second_launch_refused_until_old_host_released(self):
        with patch("connected.subprocess.run") as spawn,self.assertRaisesRegex(AssertionError,"must be released"):
            self.c.start(self.d)
        spawn.assert_not_called()
    def test_preexisting_user_console_never_adopted(self):
        self.d.state.pop("connectedHostReceipt")
        with patch.object(self.d,"ownership",return_value=self.own),patch("connected.subprocess.run") as spawn,self.assertRaisesRegex(AssertionError,"not disposable"):
            self.c.start(self.d)
        spawn.assert_not_called()
    def test_failed_active_runtime_kept_without_cleanup_input(self):
        active={**self.own,"owned":[{"ProcessId":99}]}
        with patch.object(self.d,"ownership",return_value=active),patch.object(self.d,"native") as native:
            self.c.cleanup_failure(self.d)
        native.assert_not_called()
        self.assertFalse(Path(self.spec["releasePath"]).exists())
        self.assertEqual(self.d.report["consoleFailureCleanup"]["status"],"RETAINED_FOR_DIAGNOSIS")
    def test_failure_releases_only_idle_host_without_crediting_gate(self):
        self.d.state.pop("ctrlCVerifiedCycle")
        with patch.object(self.d,"ownership",side_effect=[self.own,self.own,self.own,self.gone]),patch.object(self.d,"native",return_value={"idleMembershipVerified":True,"consoleWindow":100,"exitCommandSent":True,"gone":True}):
            self.c.cleanup_failure(self.d)
        self.assertEqual(self.d.report["consoleFailureCleanup"]["status"],"RELEASED_IDLE_HOST")
        self.assertTrue(all(x["status"]=="NOT RUN" for x in self.d.report["gates"].values()))
    def test_ownership_drift_on_final_recheck_prevents_release(self):
        foreign=copy.deepcopy(self.own);foreign["hosts"].append({**self.host,"ProcessId":43})
        with patch.object(self.d,"ownership",side_effect=[self.own,foreign]),patch.object(self.d,"native",return_value={"idleMembershipVerified":True,"consoleWindow":100,"exitCommandSent":True,"gone":True}),self.assertRaises(AssertionError):
            self.c.release_host(self.d)
        self.assertFalse(Path(self.spec["releasePath"]).exists())
    def test_public_result_omits_urls_paths_tokens_and_raw_errors(self):
        token="a"*64;url="http://127.0.0.1:1234/#access="+token
        self.d.report["gates"]["native_export"]={"status":"PASS","detail":{"ownerUrl":url,"path":"C:/Private/Owner/file"}}
        self.d.cfg["candidate"]={"ownerUrl":url}
        with patch.object(self.d,"screenshot"),redirect_stdout(io.StringIO()) as out:
            self.d.fail("connected",RuntimeError(url))
        public=(self.root/"acceptance.public.json").read_text()
        for value in (url,token,"127.0.0.1","C:/Private","private-token"):
            self.assertNotIn(value,public);self.assertNotIn(value,out.getvalue())
    def test_uncertain_exit_input_is_never_replayed_on_failure(self):
        self.d.state["consoleExitAttempted"]="cycle-1"
        with patch.object(self.d,"ownership",return_value=self.own),patch.object(self.d,"native") as native:
            self.c.cleanup_failure(self.d)
        native.assert_not_called()
        self.assertEqual(self.d.report["consoleFailureCleanup"]["status"],"RETAINED_RELEASE_UNCERTAIN")
    def test_idle_prompt_drift_prevents_exit(self):
        ready=a.read_json(self.spec["idlePath"]);ready["prompt"]="PS> user-input"
        Path(self.spec["idlePath"]).write_text(json.dumps(ready))
        with patch.object(self.d,"ownership",return_value=self.own),patch.object(self.d,"native",return_value={"idleMembershipVerified":True,"consoleWindow":100,"exitCommandSent":True,"gone":True}) as native,self.assertRaisesRegex(AssertionError,"prompt run identity"):
            self.c.release_host(self.d)
        self.assertNotIn("consoleExitIdle",[call.args[0] for call in native.call_args_list])
    def test_two_sequential_cycles_release_between_launches(self):
        events=[];active=[0]
        self.d.state.pop("connectedHostReceipt")
        self.d.cfg["connectedData"]=str(self.root)
        before={"boards":{},"proposals":[]}
        ready={"boards":{"test":{"board":{"name":"test"},"history":[1],"undo":[1]}},"proposals":[]}
        def start(d):
            self.assertEqual(active[0],0);active[0]+=1;events.append("start")
            d.state["maxConnectedHosts"]=1
            return {}
        def fixture(d,own,create):d.state["connectedBoardName"]="test"
        def stop(d):
            self.assertEqual(active[0],1);events.append("ctrl-c-shell-alive")
            return {"consoleRemainedOpen":True}
        def release(d):
            self.assertEqual(events[-1],"ctrl-c-shell-alive")
            active[0]-=1;events.append("release")
            d.state["releasedConnectedHosts"]=d.state.get("releasedConnectedHosts",0)+1
            return {"remainingOwnedConsoles":0}
        def gate(name,detail=None):self.d.report["gates"][name]={"status":"PASS"}
        with patch("connected.workspace",side_effect=[before,ready,ready,ready,ready]),patch("connected.start",side_effect=start),patch("connected.browser_fixture",side_effect=fixture),patch("connected.stop",side_effect=stop),patch("connected.release_host",side_effect=release),patch.object(self.d,"gate",side_effect=gate):
            self.c.run(self.d)
        self.assertEqual(events,["start","ctrl-c-shell-alive","release"]*2)
        self.assertEqual(active[0],0)

if __name__=="__main__":unittest.main()
