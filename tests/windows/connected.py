"""Normal-console Ctrl+C, explicit idle-host release, and workspace persistence."""
import re, subprocess
from pathlib import Path
from datetime import datetime
from acceptance import workspace, write_new, read_json, digest

def same_identity(a,b):
    return (a["pid"]==b["pid"] and a["exe"].casefold()==b["exe"].casefold()
        and abs((datetime.fromisoformat(a["startedUtc"].replace("Z","+00:00"))-
                 datetime.fromisoformat(b["startedUtc"].replace("Z","+00:00"))).total_seconds())<=.002)

def host_proof(d, own):
    receipt=read_json(d.state["connectedHostReceipt"])
    spec=read_json(receipt["specPath"])
    assert receipt["runId"]==spec["runId"]==d.cfg["runId"],"Host run identity drift"
    expected=d.process_identity(receipt["host"])
    hosts=own.get("hosts",[])
    assert len(hosts)==1 and same_identity(d.process_identity(hosts[0]),expected),"Host ownership/creation drift"
    assert receipt["specPath"] in hosts[0]["CommandLine"],"Host control identity drift"
    assert spec["hostScript"] in hosts[0]["CommandLine"],"Host launcher identity drift"
    return expected,spec

def live(d):
    own=d.ownership("connected")
    assert len(own["owned"])==1 and len(own["listeners"])==1 and own["descriptorPresent"]
    identity,_=host_proof(d,own)
    assert own["console"] and own["console"]["OwnershipVerified"],"No uniquely owned normal console"
    assert same_identity(d.process_identity(own["console"]),identity)
    assert own["owned"][0]["ParentProcessId"]==identity["pid"]
    return own

def start(d):
    assert not d.state.get("connectedHostReceipt"),"Previous test console must be released before reopen"
    own=d.ownership("connected")
    assert not own["owned"] and not own["listeners"] and not own["descriptorPresent"] and not own.get("hosts"),"Existing runtime or console is not disposable"
    output=str(d.stem("connected-start"))+".private.json"
    d.state["connectedHostReceipt"]=output;d.save() # Retain intent even if launch later fails.
    p=subprocess.run([d.cfg["pwshPath"],"-NoLogo","-NoProfile","-File",
        str(d.source/"Start-ConnectedConsole.ps1"),"-ConfigPath",d.config,"-OutputPath",output],
        capture_output=True,timeout=40,encoding="utf-8",errors="replace",creationflags=subprocess.CREATE_NO_WINDOW)
    if p.returncode:
        Path(output+".error.txt").write_text(p.stdout+"\n"+p.stderr,encoding="utf-8")
        raise RuntimeError("Normal console startup failed; see private receipt")
    own=d.wait(lambda:live(d),25)
    d.state["maxConnectedHosts"]=max(d.state.get("maxConnectedHosts",0),len(own["hosts"]))
    d.save()
    return own

def owner_url(d, own):
    info=d.native("consoleRead",identity=d.process_identity(own["owned"][0]),
        consoleIdentity=d.process_identity(own["console"]))
    url=info["ownerUrl"]
    assert re.fullmatch(r"http://127\.0\.0\.1:"+str(d.cfg["connectedPort"])+r"/#access=[a-f0-9]{64}",url)
    d.state["connectedConsoleWindow"]=info["consoleWindow"];d.save()
    return url

def browser_fixture(d, own, create):
    from playwright.sync_api import sync_playwright, expect
    url=owner_url(d,own)
    name=d.state.get("connectedBoardName","Connected acceptance "+d.cfg["runId"][-16:])
    with sync_playwright() as p:
        browser=p.chromium.launch(channel="msedge",headless=False)
        try:
            page=browser.new_page(viewport={"width":1360,"height":900})
            page.goto(url,wait_until="networkidle")
            expect(page.get_by_label("Board",exact=True)).to_be_visible()
            assert "#access=" not in page.url,"Owner token was not removed from the URL"
            if create:
                page.get_by_role("button",name="New board",exact=True).click()
                page.get_by_label("Board name",exact=True).fill(name)
                page.get_by_role("button",name="Create board",exact=True).click()
                expect(page.get_by_role("heading",name=name,exact=True)).to_be_visible()
                page.get_by_role("button",name="Create category",exact=True).click()
                form=page.get_by_role("form",name="Create category",exact=True)
                form.get_by_label("Name",exact=True).fill("Persistence witness")
                form.get_by_role("button",name="Create category",exact=True).click()
            else:
                ready=workspace(Path(d.cfg["connectedData"])/"workspace.sqlite")
                ids=[bid for bid,r in ready["boards"].items() if r["board"]["name"]==name]
                assert len(ids)==1
                page.get_by_label("Board",exact=True).select_option(ids[0])
            expect(page.get_by_role("heading",name=name,exact=True)).to_be_visible()
            hierarchy=page.get_by_role("region",name="Hierarchy List",exact=True)
            table=hierarchy.get_by_role("table",name="Nodes in structural hierarchy order",exact=True)
            expect(table.get_by_role("button",name=re.compile("^Persistence witness, Category, ID "))).to_have_count(1)
            page.screenshot(path=str(d.stem("connected-"+("created" if create else "reopened")))+".png")
        finally:browser.close()
    d.state["connectedBoardName"]=name;d.save()


def stop(d):
    own=live(d)
    result=d.native("consoleCtrlC",identity=d.process_identity(own["owned"][0]),
        consoleIdentity=d.process_identity(own["console"]))
    assert result["attachedNormalConsole"] and result["eventName"]=="CTRL_C_EVENT"
    assert result["nodeExited"] and result["nodeExitCode"]==0,"Runtime did not exit gracefully after console Ctrl+C"
    def cleaned():
        s=d.ownership("connected")
        return s if not s["owned"] and not s["listeners"] and not s["descriptorPresent"] else None
    clean=d.wait(cleaned,25)
    identity,spec=host_proof(d,clean)
    d.native("windows",identity=identity) # Shell survival is proved BEFORE any release.
    d.state["connectedConsoleWindow"]=result["consoleWindow"]
    d.state["ctrlCVerifiedCycle"]=spec["cycleId"];d.save()
    return {"method":"Windows console CTRL_C_EVENT","nodeExitCode":0,"ownedRuntimeCount":0,
        "listenerCount":0,"descriptorPresent":False,"consoleRemainedOpen":True,"manualDescriptorRemoval":False}

def release_host(d, failure=False):
    own=d.ownership("connected")
    assert not own["owned"] and not own["listeners"] and not own["descriptorPresent"],"Active or residual runtime: host retained"
    identity,spec=host_proof(d,own)
    if not failure:
        assert d.state.get("ctrlCVerifiedCycle")==spec["cycleId"],"Ctrl+C assertion must precede host release"
    def idle():
        p=Path(spec["idlePath"])
        return read_json(p) if p.exists() else None
    ready=d.wait(idle,10)
    assert ready["state"]=="idle" and ready["runId"]==d.cfg["runId"] and ready["cycleId"]==spec["cycleId"],"Idle handshake drift"
    assert same_identity(ready["identity"],identity),"Idle host creation identity drift"
    window=d.state.get("connectedConsoleWindow")
    values={"consoleWindow":window} if window else {}
    inspected=d.native("consoleInspectIdle",identity=identity,**values)
    assert inspected["idleMembershipVerified"],"Foreign console membership"
    # Recheck both toolkit and console identities immediately before the one release.
    latest=d.ownership("connected")
    assert not latest["owned"] and not latest["listeners"] and not latest["descriptorPresent"],"Runtime appeared before release"
    fresh,_=host_proof(d,latest)
    assert same_identity(fresh,identity)
    d.native("consoleInspectIdle",identity=identity,consoleWindow=inspected["consoleWindow"])
    assert ready["prompt"]==spec["idlePrompt"],"Idle prompt run identity drift"
    assert not d.state.get("consoleExitAttempted"),"Uncertain exit input must not be replayed"
    d.state["consoleExitAttempted"]=spec["cycleId"];d.save()
    released=d.native("consoleExitIdle",identity=identity,consoleWindow=inspected["consoleWindow"],idlePrompt=spec["idlePrompt"])
    assert released["exitCommandSent"],"Exit input was not confirmed"
    def gone():
        s=d.ownership("connected")
        assert not s["owned"] and not s["listeners"] and not s["descriptorPresent"],"Runtime appeared during release"
        if s.get("hosts"):return None
        return s if d.native("consoleWindowGone",consoleWindow=inspected["consoleWindow"])["gone"] else None
    d.wait(gone,15)
    d.state["connectedHostReceipt"]=None
    d.state.pop("consoleExitAttempted",None)
    d.state.pop("connectedConsoleWindow",None);d.state.pop("ctrlCVerifiedCycle",None)
    d.state["releasedConnectedHosts"]=d.state.get("releasedConnectedHosts",0)+1;d.save()
    return {"idleHandshakeVerified":True,"consoleMembershipVerified":True,
        "shellExitedAfterCtrlCAssertion":not failure,"remainingOwnedConsoles":0,"consoleWindowGone":True,"windowOrTabCloseUsed":False}

def cleanup_failure(d):
    if not d.state.get("connectedHostReceipt"):return
    try:
        # An incomplete launcher may have produced no host. Never discover a
        # replacement by PID or take over a pre-existing console to tidy the screen.
        own=d.ownership("connected")
        if not own.get("hosts"):
            d.report["consoleFailureCleanup"]={"status":"NO_OWNED_HOST"}
            d.state["connectedHostReceipt"]=None
        elif d.state.get("consoleExitAttempted"):
            d.report["consoleFailureCleanup"]={"status":"RETAINED_RELEASE_UNCERTAIN"}
        else:
            detail=release_host(d,failure=True)
            d.report["consoleFailureCleanup"]={"status":"RELEASED_IDLE_HOST",**detail}
    except Exception as error:
        d.report["consoleFailureCleanup"]={"status":"RETAINED_FOR_DIAGNOSIS","class":type(error).__name__}
    d.save()

def run(d):
    before=workspace(Path(d.cfg["connectedData"])/"workspace.sqlite")
    write_new(str(d.stem("connected-existing-workspace"))+".private.json",before)
    try:
        own=start(d)
        browser_fixture(d,own,True)
        ready=workspace(Path(d.cfg["connectedData"])/"workspace.sqlite")
        if before:
            for bid,rec in before["boards"].items():
                assert ready["boards"][bid]==rec,"Pre-existing connected board changed"
            assert ready["proposals"]==before["proposals"],"Existing connected proposals changed"
            assert len(set(ready["boards"])-set(before["boards"]))==1,"Expected exactly one new connected board"
        records=[r for r in ready["boards"].values() if r["board"]["name"]==d.state["connectedBoardName"]]
        assert len(records)==1 and records[0]["history"] and records[0]["undo"]
        d.state["connectedReady"]=ready;d.save()
        write_new(str(d.stem("connected-ready"))+".private.json",ready)
        first=stop(d)
        d.gate("connected_ctrl_c",first);d.gate("connected_cleanup",first)
        d.gate("connected_first_console_release",release_host(d))
        assert workspace(Path(d.cfg["connectedData"])/"workspace.sqlite")==ready
        d.gate("connected_workspace_preserved",{"workspaceSha256":digest(ready),"nonemptyBoardCount":len(ready["boards"])})
        reopened=start(d)
        browser_fixture(d,reopened,False)
        assert workspace(Path(d.cfg["connectedData"])/"workspace.sqlite")==ready
        final=stop(d)
        assert workspace(Path(d.cfg["connectedData"])/"workspace.sqlite")==ready
        d.report["connectedFinalCleanup"]=final;d.save()
        d.gate("connected_reopen",{"workspaceAndHistoryExactMatch":True,"testBoardRendered":True,"finalCleanup":final})
        d.gate("connected_final_console_release",release_host(d))
        assert d.state["maxConnectedHosts"]==1 and d.state["releasedConnectedHosts"]==2
        d.gate("connected_console_bound",{"maximumSimultaneousHosts":1,"releasedHosts":2,"remainingOwnedConsoles":0})
    finally:
        cleanup_failure(d)
