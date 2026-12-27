"""Windows acceptance driver. UI writes; read-only SQLite assertions; private receipts."""
import argparse, copy, hashlib, json, re, sqlite3, subprocess, sys, time
from datetime import datetime, timezone
from pathlib import Path

GATES = ["native_import", "imported_board_exists", "planning_drag_with_child",
 "cross_category_cancel", "cross_category_approve", "merge_cancel", "merge_approve",
 "merge_undo", "merge_redo", "native_export", "export_hierarchy", "second_launch_focus",
 "normal_close", "first_cleanup", "restart_persistence", "restart_undo",
 "second_normal_close", "second_cleanup", "connected_ctrl_c", "connected_cleanup",
 "connected_first_console_release", "connected_workspace_preserved", "connected_reopen",
 "connected_final_console_release", "connected_console_bound",
 "react_light", "react_dark", "create_empty_board", "native_schema", "native_agent_mcp"]

def digest(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(",",":"),ensure_ascii=False).encode()).hexdigest()
def read_json(p):
    return json.loads(Path(p).read_text(encoding="utf-8-sig"))
def write_new(p, value):
    with Path(p).open("x",encoding="utf-8") as f:
        json.dump(value,f,ensure_ascii=False,indent=2,allow_nan=False)
def workspace(path):
    if not Path(path).exists():return None
    con=sqlite3.connect(Path(path).resolve().as_uri()+"?mode=ro",uri=True,timeout=5)
    try:
        con.execute("PRAGMA query_only=ON")
        row=con.execute("SELECT payload FROM workspace WHERE id=1").fetchone()
        return json.loads(row[0]) if row else None
    finally: con.close()

class Driver:
    def __init__(self, config):
        self.cfg=read_json(config);self.config=str(Path(config).resolve())
        self.root=Path(self.cfg["evidenceRoot"]);self.source=Path(__file__).resolve().parent
        self.state_path=self.root/"driver-state.json"
        self.state=read_json(self.state_path) if self.state_path.exists() else {"serial":0}
        self.report_path=self.root/"acceptance.json"
        self.report=read_json(self.report_path) if self.report_path.exists() else {
            "schema":1,"runId":self.cfg["runId"],"candidate":self.cfg["candidate"],
            "gates":{g:{"status":"NOT RUN"} for g in GATES},"failures":[]}
        self.identity=self.state.get("identity");self.hwnd=self.state.get("hwnd")
        self.active_gate=None
    def save(self):
        self.report["updatedUtc"]=datetime.now(timezone.utc).isoformat()
        self.state_path.write_text(json.dumps(self.state,indent=2),encoding="utf-8")
        self.report_path.write_text(json.dumps(self.report,indent=2),encoding="utf-8")
        public={"schema":1,"result":self.report.get("result","RUNNING"),
            "gates":{name:g["status"] for name,g in self.report["gates"].items()},
            "failures":[{"phase":f["phase"],"class":f["class"],"classification":f["classification"]} for f in self.report["failures"]],
            "consoleLifecycle":{"maximumSimultaneousHosts":self.state.get("maxConnectedHosts",0),
                "releasedHosts":self.state.get("releasedConnectedHosts",0),
                "pendingHost":bool(self.state.get("connectedHostReceipt"))}}
        (self.root/"acceptance.public.json").write_text(json.dumps(public,indent=2),encoding="utf-8")
    def stem(self, label):
        self.state["serial"]+=1;self.save()
        return self.root/("%04d-%s"%(self.state["serial"],label))
    def native(self, action, **values):
        stem=self.stem(action)
        request={"action":action,"raw":True}
        if self.identity:request.update(identity=self.identity,hwnd=self.hwnd)
        request.update(values)
        write_new(str(stem)+".request.json",request)
        response=str(stem)+".response.json"
        run=subprocess.run([self.cfg["nativeHelper"],str(stem)+".request.json",response],
            capture_output=True,timeout=25,encoding="utf-8",errors="replace",creationflags=subprocess.CREATE_NO_WINDOW)
        if not Path(response).exists():raise RuntimeError("Native helper returned no receipt: "+str(run.returncode))
        result=read_json(response)
        if not result.get("ok"):raise RuntimeError(result.get("error","native failure"))
        if run.returncode:raise RuntimeError("Native helper exit "+str(run.returncode))
        return result["result"]
    def ownership(self, mode="desktop"):
        out=str(self.stem("ownership-"+mode))+".json"
        p=subprocess.run([self.cfg["pwshPath"],"-NoLogo","-NoProfile","-File",
            str(self.source/"Observe-Ownership.ps1"),"-ConfigPath",self.config,
            "-Mode",mode,"-OutputPath",out,"-ExpectedPort",str(self.state.get("desktopPort",0))],capture_output=True,timeout=40,encoding="utf-8",errors="replace",creationflags=subprocess.CREATE_NO_WINDOW)
        if p.returncode:
            Path(out+".error.txt").write_text(p.stdout+"\n"+p.stderr,encoding="utf-8")
            raise RuntimeError("Ownership check failed; see private receipt")
        return read_json(out)
    @staticmethod
    def process_identity(p):
        assert p["OwnershipVerified"] and p["TokenMatched"],"Unverified process"
        return {"pid":p["ProcessId"],"exe":p["ExecutablePath"],"startedUtc":p["CreationTimeUtc"]}
    def bind(self):
        own=self.ownership()
        shells=[p for p in own["owned"] if p["ExecutablePath"].lower()==self.cfg["appPath"].lower()]
        assert len(shells)==1,"Expected one installed shell"
        self.identity=self.process_identity(shells[0])
        wins=self.native("windows")["windows"]
        main=[w for w in wins if w["title"]=="Hierarchy Board" and w["className"]=="Tauri Window"]
        assert len(main)==1,"Expected one plain installed main window"
        self.hwnd=main[0]["hwnd"];self.state.update(identity=self.identity,hwnd=self.hwnd)
        self.state["desktopPort"]=own["port"];self.save()
        return own
    def tree(self):
        for attempt in range(3):
            try:
                result=self.native("tree");break
            except RuntimeError as error:
                if "ElementNotAvailableException" not in str(error) or attempt==2:raise
                time.sleep(.3)
        return [x for x in result["elements"] if x.get("rect") and x["rect"][2]>0 and x["rect"][3]>0 and not x["offscreen"]]
    def find(self, name=None, type=None, automationId=None, cls=None, contains=None):
        query={}
        if name is not None:query["queryName"]=name
        if type is not None:query["queryType"]=type
        if automationId is not None:query["queryAutomationId"]=automationId
        if cls is not None:query["queryClassContains"]=cls
        if contains is not None:query["queryNameContains"]=contains
        return self.native("query",**query)["element"]
    def observe(self, name=None, type=None, automationId=None, cls=None, contains=None):
        # Read-only UIA state witness. Native bridge returns no runtime ID, so the
        # result cannot be passed to act() and cannot generate input.
        query={}
        if name is not None:query["queryName"]=name
        if type is not None:query["queryType"]=type
        if automationId is not None:query["queryAutomationId"]=automationId
        if cls is not None:query["queryClassContains"]=cls
        if contains is not None:query["queryNameContains"]=contains
        return self.native("observe",**query)["element"]
    def act(self, action, el, **kw):
        result=self.native(action,rid=el["rid"],name=el["name"],**kw)
        time.sleep(.2)
        return result
    def button(self, name):self.act("invoke",self.find(name=name,type="Button"))
    def record(self, label):
        value=workspace(Path(self.cfg["desktopData"])/"workspace.sqlite")
        self.preserve(value);write_new(str(self.stem("workspace-"+label))+".json",value)
        return value
    def preserve(self, value):
        base=self.state.get("baseline")
        if base is None:return
        assert value is not None,"Workspace vanished"
        for bid,rec in base["boards"].items():
            assert value["boards"].get(bid)==rec,"Existing board changed: "+bid
        old_ids=set(base["boards"])
        assert [p for p in value["proposals"] if p.get("boardId") in old_ids]==base["proposals"],"Existing proposals changed"
    def baseline(self):
        if "baseline" in self.state:return
        value=workspace(Path(self.cfg["desktopData"])/"workspace.sqlite")
        assert value and self.cfg.get("preserveExistingBoards") is True,"Existing workspace use requires explicit preservation mode"
        assert not Path(self.cfg["exportPath"]).exists(),"Export destination already exists"
        self.state["baseline"]=value;self.save()
        write_new(self.root/"workspace-before.private.json",value)
        con=sqlite3.connect((Path(self.cfg["desktopData"])/"workspace.sqlite").resolve().as_uri()+"?mode=ro",uri=True)
        dst=sqlite3.connect(self.root/"workspace-before.sqlite")
        try:con.backup(dst)
        finally:dst.close();con.close()
    def gate(self,name,detail=None):
        self.preserve(workspace(Path(self.cfg["desktopData"])/"workspace.sqlite"))
        self.report["gates"][name]={"status":"PASS","detail":detail or {}}
        i=GATES.index(name)+1
        self.active_gate=GATES[i] if i<len(GATES) else None
        self.save();write_new(str(self.stem("gate-"+name))+".json",self.report["gates"][name])
        print(json.dumps({"gate":name,"status":"PASS"}),flush=True)
    def wait(self,fn,seconds=10):
        end=time.monotonic()+seconds;last=None
        while time.monotonic()<end:
            try:
                value=fn()
                if value:return value
            except (AssertionError,RuntimeError) as e:last=e
            time.sleep(.25)
        raise AssertionError("Postcondition timed out"+(": "+str(last) if last else ""))
    def new_record(self):
        w=self.record("observed")
        return w["boards"][self.state["boardId"]]
    def screenshot(self,label):
        self.native("screenshot",path=str(self.stem(label))+".png")
    def begin_import(self):
        self.active_gate="native_import"
        self.bind();self.baseline();self.native("activate")
        self.state["beforeImport"]=self.record("before-import");self.save()
        self.button("Import JSON")
        self.screenshot("import-dialog")
    def picker_open(self):
        assert self.observe(name="Import behavior",type="ComboBox")["value"]=="New board"
        self.act("invoke",self.find(automationId="import-file",type="Button"))
        self.bind_dialog("Open")
        self.screenshot("native-open-dialog")
    def bind_dialog(self, title):
        own=self.ownership()
        candidates=[]
        for p in own["owned"]:
            if p["Name"]=="hierarchy-node.exe":continue
            identity=self.process_identity(p)
            try:wins=self.native("windows",identity=identity)["windows"]
            except RuntimeError:continue
            for w in wins:
                if w["visible"] and w["className"]=="#32770" and w["title"]==title:
                    candidates.append((identity,w))
        assert len(candidates)==1,"Expected one owned native "+title+" dialog; found "+str(len(candidates))
        self.state["mainIdentity"]=self.identity;self.state["mainHwnd"]=self.hwnd
        self.identity,self.hwnd=candidates[0][0],candidates[0][1]["hwnd"]
        self.state.update(identity=self.identity,hwnd=self.hwnd);self.save()
        self.native("activate") # Foreground precondition before any native dialog input.
    def complete_import(self):
        file_edit=self.find(name="File name:",type="Edit",automationId="1148")
        self.act("setValue",file_edit,value=self.cfg["importPath"])
        assert self.find(name="File name:",type="Edit",automationId="1148")["value"]==self.cfg["importPath"]
        self.act("click",self.find(name="Open",automationId="1",cls="Button"))
        self.identity=self.state["mainIdentity"];self.hwnd=self.state["mainHwnd"]
        self.state.update(identity=self.identity,hwnd=self.hwnd);self.save()
        expected_text=Path(self.cfg["importPath"]).read_text(encoding="utf-8")
        expected_bytes=expected_text.encode("utf-8")
        expected_sha=hashlib.sha256(expected_bytes).hexdigest()
        def file_loaded():
            observed=self.observe(name="JSON data",type="Edit")
            return observed["valueUtf8Length"]==len(expected_bytes) and observed["valueSha256"]==expected_sha
        self.wait(file_loaded,15)
        assert self.observe(name="Import behavior",type="ComboBox")["value"]=="New board"
        schema_summary=self.find(name="Optional validation schema",type="Button")
        self.act("expand",schema_summary)
        self.native("scrollIntoView",queryName="Validation schema JSON",queryType="Edit")
        schema_edit=self.wait(lambda:self.find(name="Validation schema JSON",type="Edit"),5)
        schema_value='{"type":"array","minItems":2}'
        typed_schema=self.act("typeText",schema_edit,value=schema_value)
        schema_bytes=schema_value.encode("utf-8")
        assert typed_schema["selectionEvents"]==4
        assert typed_schema["textEvents"]==len(schema_value)*2
        assert typed_schema["sent"]==typed_schema["selectionEvents"]+typed_schema["textEvents"]
        assert typed_schema["valueUtf8Length"]==len(schema_bytes)
        assert typed_schema["valueSha256"]==hashlib.sha256(schema_bytes).hexdigest()
        assert self.find(name="Validation schema JSON",type="Edit")["value"]==schema_value
        assert self.record("before-preview")==self.state["beforeImport"]
        self.button("Validate & preview")
        self.wait(lambda:self.observe(name="Approve import",type="Button"),10)
        self.native("scrollIntoView",queryName="Approve import",queryType="Button")
        approve_import=self.wait(lambda:self.find(name="Approve import",type="Button"),5)
        assert self.record("after-preview")==self.state["beforeImport"],"Preview mutated the workspace"
        self.act("invoke",approve_import)
        old=set(self.state["beforeImport"]["boards"])
        def imported():
            w=self.record("import-check");new=set(w["boards"])-old
            assert len(new)==1,"Expected exactly one newly imported board"
            return (next(iter(new)),w)
        bid,w=self.wait(imported,15)
        rec=w["boards"][bid];b=rec["board"];nodes={n["id"]:n for n in b["nodes"]}
        expected={"tools":None,"apps":None,"planning":"apps","repo-planner":"planning","repo-vault":"apps","repo-toolkit":"tools","repo-packages":"tools"}
        assert {k:v["parentId"] for k,v in nodes.items()}==expected
        assert nodes["repo-planner"]["label"]=="demo-calendar"
        assert rec["undo"] and rec["history"]
        self.state.update(boardId=bid,boardName=b["name"],afterImport=rec);self.save()
        assert self.observe(name="Board",type="ComboBox")["value"]==b["name"]+" · "+bid
        if self.cfg.get("nativeBoardName"):
            # Name only the newly imported board so later runs can select it uniquely.
            unique=self.cfg["nativeBoardName"]
            assert not any(r["board"]["name"]==unique for r in self.state["baseline"]["boards"].values()),"Disposable board name already exists"
            self.native("scrollIntoView",queryName="Rename board",queryType="Button")
            rename_board=self.wait(lambda:self.find(name="Rename board",type="Button"),5)
            self.act("invoke",rename_board)
            self.act("setValue",self.find(name="Board name",type="Edit"),value=unique)
            self.button("Save board name")
            renamed=self.wait(lambda:self.changed_record(rec),12)
            expected=copy.deepcopy(b);expected["name"]=unique
            assert self.board_content(renamed["board"])==self.board_content(expected)
            rec=renamed;b=rec["board"];self.state.update(boardName=unique,afterImport=rec);self.save()
            assert self.observe(name="Board",type="ComboBox")["value"]==unique+" · "+bid
        self.gate("native_schema",{"nativeWebView":True,"schemaValidated":True,"previewUnchanged":True})
        self.gate("native_import",{"chooser":"Windows Open","newBoard":True,"previewUnchanged":True})
        self.gate("imported_board_exists",{"boardId":bid,"boardName":b["name"],"nodes":len(nodes)})
        self.screenshot("imported-board")
    def planning_drag(self):
        self.active_gate="planning_drag_with_child"

        self.native("scrollIntoView",queryName="Canvas",queryType="Button")
        canvas_view=self.wait(lambda:self.find(name="Canvas",type="Button"),5)
        self.act("invoke",canvas_view)

        self.native("scrollIntoView",queryName="Fit board",queryType="Button")
        fit_board=self.wait(lambda:self.find(name="Fit board",type="Button"),5)
        self.act("invoke",fit_board)

        before=self.new_record()

        self.native(
            "scrollIntoView",
            queryName="demo-calendar, Item, ID repo-planner",
            queryType="Button",
            queryClassContains="canvas-item-handle",
        )
        head=self.wait(lambda:self.find(
            name="Planning, Category, ID planning",
            type="Button",
            cls="canvas-category-handle",
        ),5)
        child=self.wait(lambda:self.find(
            name="demo-calendar, Item, ID repo-planner",
            type="Button",
            cls="canvas-item-handle",
        ),5)

        x,y,w,h=head["rect"];px=int(x+min(70,w/3));py=int(y+h/2)
        self.native("drag",x=px,y=py,toX=px+12,toY=py+16)
        after=self.wait(lambda:self.changed_record(before),12)
        b,a=before["board"],after["board"]
        assert a["nodes"]==b["nodes"],"Drag changed structural nodes"
        assert a["layout"]["planning"]!=b["layout"]["planning"]
        assert a["layout"]["repo-planner"]==b["layout"]["repo-planner"],"Child local position changed"
        head2=self.find(name="Planning, Category, ID planning",type="Button",cls="canvas-category-handle")
        child2=self.find(name="demo-calendar, Item, ID repo-planner",type="Button",cls="canvas-item-handle")
        delta=[head2["rect"][i]-head["rect"][i] for i in (0,1)]
        child_delta=[child2["rect"][i]-child["rect"][i] for i in (0,1)]
        assert any(abs(x)>=4 for x in delta)
        assert all(abs(x-y)<=2 for x,y in zip(delta,child_delta)),"Child did not travel with category"
        assert len(after["history"])==len(before["history"])+1
        self.state["afterDrag"]=after;self.save()
        self.gate("planning_drag_with_child",{"categoryScreenDelta":delta,"childScreenDelta":child_delta,"structuralParentsUnchanged":True})
        self.screenshot("planning-moved")
    def changed_record(self,before):
        after=self.new_record()
        return after if after["board"]["revision"]>before["board"]["revision"] else None
    def open_move(self):
        self.act("click",self.find(name="demo-notebook, Item, ID repo-vault",type="Button",cls="canvas-item-handle"))
        self.native("scrollIntoView",queryName="Move selected nodes",queryType="Button")
        move_selected=self.wait(lambda:self.find(name="Move selected nodes",type="Button"),5)
        self.act("invoke",move_selected)
    @staticmethod
    def category_choices(board):
        index={n["id"]:n for n in board["nodes"]}
        def path(node):
            parts=[node["label"]];parent=node.get("parentId");seen={node["id"]}
            while parent is not None:
                assert parent in index and parent not in seen,"Invalid category ancestry"
                seen.add(parent);node=index[parent];parts.append(node["label"]);parent=node.get("parentId")
            return " / ".join(reversed(parts))
        values=["Unsorted / board root"]+[path(n)+" · "+n["id"] for n in board["nodes"] if n["kind"]=="container"]
        assert len(values)==len(set(values)) and len(values)<=32,"Choice labels must be unique and bounded"
        return values
    def choose(self,label,value,keyboardValues=None):
        self.native("scrollIntoView",queryName=label,queryType="ComboBox")
        combo=self.wait(lambda:self.find(name=label,type="ComboBox"),5)
        own=self.ownership()
        allowed=[]
        for p in own["owned"]:
            self.process_identity(p)  # require toolkit ownership/token proof before trusting its PID
            allowed.append(p["ProcessId"])
        assert allowed and len(allowed)<=32,"Unexpected owned provider process count"
        extra={"keyboardValues":keyboardValues} if keyboardValues is not None else {}
        # WebView2's React select can advertise ExpandCollapse without opening its
        # options. Open the witnessed combo through the existing foreground/point
        # guards before the unchanged exact, ownership-scoped selection action.
        self.act("click",combo)
        choice_result=self.act("choose",combo,value=value,allowedProcessIds=allowed,**extra)
        assert self.observe(name=label,type="ComboBox")["value"]==value
        return choice_result
    def complete_moves(self):
        before=self.new_record()
        choices=self.category_choices(before["board"])
        assert choices.count("Developer tools · tools")==1
        self.choose("Move to","Developer tools · tools",keyboardValues=choices)

        self.native("scrollIntoView",queryName="Cancel",queryType="Button")
        cancel_move=self.wait(lambda:self.find(name="Cancel",type="Button"),5)
        self.act("invoke",cancel_move)

        assert self.new_record()==before,"Cancelled move changed board/history"
        self.gate("cross_category_cancel",{"recordUnchanged":True})

        self.native("scrollIntoView",queryName="Move selected nodes",queryType="Button")
        move_selected=self.wait(lambda:self.find(name="Move selected nodes",type="Button"),5)
        self.act("invoke",move_selected)

        self.choose("Move to","Developer tools · tools",keyboardValues=choices)

        self.native("scrollIntoView",queryName="Create proposal",queryType="Button")
        create_proposal=self.wait(lambda:self.find(name="Create proposal",type="Button"),5)
        self.act("invoke",create_proposal)

        assert self.new_record()==before,"Proposal creation changed the board"

        self.native("scrollIntoView",queryName="Approve change",queryType="Button")
        approve_change=self.wait(lambda:self.find(name="Approve change",type="Button"),5)
        self.act("invoke",approve_change)
        after=self.wait(lambda:self.changed_record(before),12)
        old={n["id"]:n for n in before["board"]["nodes"]}
        new={n["id"]:n for n in after["board"]["nodes"]}
        expected=copy.deepcopy(old);expected["repo-vault"]["parentId"]="tools";expected["tools"]["collapsed"]=False
        assert new==expected,"Approved move changed unexpected nodes"
        assert len(after["undo"])==len(before["undo"])+1
        self.state["beforeMerge"]=after;self.save()
        self.gate("cross_category_approve",{"nodeId":"repo-vault","parentId":"tools"})
    @staticmethod
    def board_content(board):
        b=copy.deepcopy(board);b.pop("revision",None);b.pop("updatedAt",None);b["nodes"]=sorted(b["nodes"],key=lambda n:n["id"]);return b
    def merge_dialog(self):
        self.native(
            "scrollIntoView",
            queryName="Applications, Category, ID apps",
            queryType="Button",
            queryClassContains="canvas-category-handle",
        )
        applications=self.wait(lambda:self.find(
            name="Applications, Category, ID apps",
            type="Button",
            cls="canvas-category-handle",
        ),5)
        self.act("click",applications)

        self.native("scrollIntoView",queryName="Merge category",queryType="Button")
        merge_category=self.wait(lambda:self.find(name="Merge category",type="Button"),5)
        self.act("invoke",merge_category)

        assert self.observe(name="Merge into",type="ComboBox")["value"]=="Developer tools · tools"
    def merges(self):
        before=self.new_record();self.state["beforeMerge"]=before;self.save()

        self.merge_dialog()
        self.native("scrollIntoView",queryName="Cancel",queryType="Button")
        cancel_merge=self.wait(lambda:self.find(name="Cancel",type="Button"),5)
        self.act("invoke",cancel_merge)

        assert self.new_record()==before,"Cancelled merge changed board/history"
        self.gate("merge_cancel",{"recordUnchanged":True})

        self.merge_dialog()
        self.native("scrollIntoView",queryName="Create proposal",queryType="Button")
        create_proposal=self.wait(lambda:self.find(name="Create proposal",type="Button"),5)
        self.act("invoke",create_proposal)

        assert self.new_record()==before,"Proposal creation changed the board"

        self.native("scrollIntoView",queryName="Approve change",queryType="Button")
        approve_change=self.wait(lambda:self.find(name="Approve change",type="Button"),5)
        self.act("invoke",approve_change)

        merged=self.wait(lambda:self.changed_record(before),12)
        nodes={n["id"]:n for n in merged["board"]["nodes"]}
        assert set(nodes)=={n["id"] for n in before["board"]["nodes"]}-{"apps"}
        assert nodes["planning"]["parentId"]=="tools"
        assert nodes["repo-planner"]["parentId"]=="planning"
        assert nodes["repo-vault"]["parentId"]=="tools"
        assert any(x.get("id")=="apps" for x in nodes["tools"].get("origins",[]))
        self.state["afterMerge"]=merged;self.save()
        self.gate("merge_approve",{"sourceRetired":"apps","destination":"tools","nestedChildPreserved":True})

        self.native("scrollIntoView",queryName="Undo",queryType="Button")
        undo_button=self.wait(lambda:self.find(name="Undo",type="Button"),5)
        self.act("invoke",undo_button)

        undone=self.wait(lambda:self.changed_record(merged),12)
        assert self.board_content(undone["board"])==self.board_content(before["board"])
        assert undone["undo"]==before["undo"] and len(undone["redo"])==1
        self.gate("merge_undo",{"hierarchyAndLayoutRestored":True})

        self.native("scrollIntoView",queryName="Redo",queryType="Button")
        redo_button=self.wait(lambda:self.find(name="Redo",type="Button"),5)
        self.act("invoke",redo_button)

        redone=self.wait(lambda:self.changed_record(undone),12)
        assert self.board_content(redone["board"])==self.board_content(merged["board"])
        assert len(redone["redo"])==0 and len(redone["undo"])==len(merged["undo"])
        self.state["beforeRestart"]=redone;self.save()
        self.gate("merge_redo",{"mergeReapplied":True})
        self.screenshot("merged-and-redone")
    def export_open(self):
        self.bind()
        assert not Path(self.cfg["exportPath"]).exists(),"Export destination already exists"
        self.button("Export JSON")
        self.bind_dialog("Export hierarchy board")
        self.screenshot("native-save-dialog")
    def complete_export(self):
        assert not Path(self.cfg["exportPath"]).exists()
        self.act("typeText",self.find(name="File name:",type="Edit"),value=self.cfg["exportPath"])
        self.native("keys",keys=[9])
        assert self.find(name="File name:",type="Edit")["value"]==self.cfg["exportPath"]
        self.act("click",self.find(name="Save",type="Button",automationId="1"))
        self.identity=self.state["mainIdentity"];self.hwnd=self.state["mainHwnd"]
        self.state.update(identity=self.identity,hwnd=self.hwnd);self.save()
        self.wait(lambda:Path(self.cfg["exportPath"]).is_file() and Path(self.cfg["exportPath"]).stat().st_size>0,12)
        exported=read_json(self.cfg["exportPath"]);record=self.new_record()
        assert exported==record["board"],"Native export differs from persisted selected board"
        assert record==self.state["beforeRestart"],"Export changed board/history"
        nodes={n["id"]:n for n in exported["nodes"]}
        assert "apps" not in nodes and nodes["planning"]["parentId"]=="tools"
        assert nodes["repo-planner"]["parentId"]=="planning" and nodes["repo-vault"]["parentId"]=="tools"
        assert not any(k in exported for k in ("undo","redo","history","agentToken","ownerToken"))
        sha=hashlib.sha256(Path(self.cfg["exportPath"]).read_bytes()).hexdigest()
        self.gate("native_export",{"dialog":"Export hierarchy board","path":self.cfg["exportPath"],"sha256":sha})
        self.gate("export_hierarchy",{"exactBoardMatch":True,"nodes":len(nodes),"revision":exported["revision"]})
    def duplicate_focus(self):
        before=self.bind();old_identity=copy.deepcopy(self.identity);old_hwnd=self.hwnd
        self.act("invoke",self.find(name="Minimize",type="Button",automationId="Minimize"))
        away=self.native("windows")
        assert any(w["hwnd"]==old_hwnd and w["minimized"] for w in away["windows"])
        assert away["foreground"]!=old_hwnd,"Need real focus loss before testing restoration"
        p=subprocess.Popen([self.cfg["appPath"]],cwd=str(Path(self.cfg["appPath"]).parent),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        p.wait(timeout=15) # A timeout leaves the app intact for diagnosis.
        assert p.returncode==0,"Second instance did not exit successfully"
        def focused():
            w=self.native("windows")
            main=[x for x in w["windows"] if x["className"]=="Tauri Window"]
            assert len(main)==1 and main[0]["hwnd"]==old_hwnd
            return w if not main[0]["minimized"] and w["foreground"]==old_hwnd and w["focus"]["available"] and w["focus"]["focusRoot"]==old_hwnd else None
        observed=self.wait(focused,12)
        after=self.ownership()
        shells=[x for x in after["owned"] if x["ExecutablePath"].lower()==self.cfg["appPath"].lower()]
        assert len(shells)==1 and self.process_identity(shells[0])==old_identity
        assert self.new_record()==self.state["beforeRestart"]
        self.gate("second_launch_focus",{"sameWindow":True,"mainWindowCount":1,"foregroundRestored":True,"keyboardFocusWithinWindow":True,"duplicateExitCode":p.returncode})
    def close_and_check(self,second=False):
        # Reacquire ownership immediately before normal WindowPattern.Close.
        self.bind();before=self.new_record()
        requested=self.native("close")
        assert requested["normalCloseRequested"]
        def gone():
            own=self.ownership()
            return own if not own["owned"] and not own["listeners"] and not own["descriptorPresent"] else None
        final=self.wait(gone,25)
        assert self.new_record()==before
        self.gate("second_normal_close" if second else "normal_close",{"method":"UIA WindowPattern.Close","forcedStop":False})
        self.gate("second_cleanup" if second else "first_cleanup",{"shells":0,"companions":0,"webViews":0,"listeners":0,"descriptorPresent":False,"port":final["port"]})
    def restart_cycle(self):
        own=self.ownership()
        assert not own["owned"] and not own["listeners"] and not own["descriptorPresent"]
        assert self.new_record()==self.state["beforeRestart"]
        log=open(str(self.stem("desktop-launch"))+".private.log","xb")
        subprocess.Popen([self.cfg["pwshPath"],"-NoLogo","-NoProfile","-File",self.cfg["desktopLauncher"]],
            cwd=str(Path(self.cfg["desktopLauncher"]).parent),stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
        log.close()
        self.wait(lambda:self.bind(),25)
        self.wait(lambda:self.observe(name="Board",type="ComboBox"),20)
        record=self.new_record()
        assert record==self.state["beforeRestart"],"Board or history changed across normal restart"
        label=self.state["boardName"]+" · "+self.state["boardId"]
        board_observation=self.observe(name="Board",type="ComboBox")
        if board_observation["value"]!=label:
            choice_result=self.choose("Board",label)
            assert choice_result["postconditionValueUtf8Length"]==len(label.encode("utf-8"))
            assert choice_result["postconditionValueSha256"]==hashlib.sha256(label.encode("utf-8")).hexdigest()
        assert self.observe(name="Board",type="ComboBox")["value"]==label
        self.gate("restart_persistence",{"boardId":self.state["boardId"],"boardName":self.state["boardName"],"revision":record["board"]["revision"],"history":len(record["history"]),"undoDepth":len(record["undo"]),"exactRecordMatch":True})

        self.native("scrollIntoView",queryName="Undo",queryType="Button")
        restart_undo=self.wait(lambda:self.find(name="Undo",type="Button"),5)
        self.act("invoke",restart_undo)

        undone=self.wait(lambda:self.changed_record(record),12)
        assert self.board_content(undone["board"])==self.board_content(self.state["beforeMerge"]["board"])
        assert len(undone["undo"])==len(record["undo"])-1 and len(undone["redo"])==1
        self.gate("restart_undo",{"mergeReversedAfterRestart":True,"revision":undone["board"]["revision"]})
        self.state["afterRestartUndo"]=undone;self.save()
        self.screenshot("undo-after-restart")
        self.close_and_check(second=True)
    def fail(self,phase,e):
        failure={"phase":phase,"class":type(e).__name__,"detail":re.sub(r"(#access=)[a-f0-9]+",r"\1<redacted>",str(e))[:700]}
        failure["classification"]="ENVIRONMENT" if "acquire foreground" in str(e) else "UNKNOWN"
        if self.active_gate and self.report["gates"][self.active_gate]["status"]!="PASS":
            self.report["gates"][self.active_gate]={"status":"FAIL","failure":len(self.report["failures"])}
        self.report["failures"].append(failure);self.report["result"]="SETUP_PARTIAL";self.save()
        try:self.screenshot("failure")
        except Exception:pass
        print(json.dumps({"failure":{"phase":phase,"class":failure["class"],"classification":failure["classification"]}}),flush=True)

    def start_desktop_if_needed(self):
        own=self.ownership()
        shells=[x for x in own["owned"] if x["ExecutablePath"].lower()==self.cfg["appPath"].lower()]
        if shells:
            self.bind()
            return
        assert not own["owned"] and not own["listeners"] and not own["descriptorPresent"],"Residual desktop state; inspect before launching"
        log=open(str(self.stem("desktop-launch"))+".private.log","xb")
        try:
            subprocess.Popen([self.cfg["pwshPath"],"-NoLogo","-NoProfile","-File",self.cfg["desktopLauncher"]],
                cwd=str(self.root),stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
        finally:log.close()
        self.wait(lambda:self.bind(),25)
        self.wait(lambda:self.find(name="Board",type="ComboBox"),20)
    def run_native(self):
        self.active_gate="native_import"
        self.start_desktop_if_needed()
        self.prepare_react()
        self.begin_import();self.picker_open();self.complete_import()
        self.agent_boundary()
        self.planning_drag();self.open_move();self.complete_moves();self.merges()
        self.export_open();self.complete_export();self.duplicate_focus()
        self.close_and_check();self.restart_cycle()

    def prepare_react(self):
        self.bind();self.baseline();self.native("activate")
        for label,gate in [("Light","react_light"),("Dark","react_dark")]:
            self.active_gate=gate
            self.choose("Appearance",label,keyboardValues=["System","Light","Dark"])
            self.find(name="Board",type="ComboBox")
            self.find(name="Create item",type="Button")
            self.find(name="Create category",type="Button")
            self.screenshot("react-"+label.lower())
            self.gate(gate,{"appearance":label,"reactControlsMeaningful":True,"screenshotCaptured":True})
        self.active_gate="create_empty_board"
        before=self.record("before-empty-board")
        self.button("New board")
        self.act("setValue",self.find(name="Board name",type="Edit"),value=self.cfg["nativeBoardName"]+" empty")
        self.button("Create board")
        def created():
            value=self.record("empty-board-check")
            added=set(value["boards"])-set(before["boards"])
            if len(added)!=1:return None
            record=value["boards"][next(iter(added))]
            assert record["board"]["nodes"]==[] and record["board"]["revision"]==0
            return record
        self.wait(created,12)
        self.gate("create_empty_board",{"empty":True,"revision":0})

    def agent_boundary(self):
        from urllib.request import Request,urlopen
        from urllib.error import HTTPError
        self.active_gate="native_agent_mcp"
        descriptor=read_json(Path(self.cfg["desktopData"])/"mcp-connection.json")
        assert set(descriptor)=={"version","endpoint","agentToken","instanceId"},"Unexpected descriptor fields"
        assert descriptor["endpoint"]=="http://127.0.0.1:"+str(self.state["desktopPort"])
        def request(path,body):
            req=Request(descriptor["endpoint"]+path,data=json.dumps(body).encode(),headers={
                "Content-Type":"application/json","Accept":"application/json, text/event-stream","Authorization":"Bearer "+descriptor["agentToken"]})
            try:
                with urlopen(req,timeout=10) as response:return response.status,json.loads(response.read())
            except HTTPError as error:return error.code,json.loads(error.read())
        def mcp(method,params=None):
            status,result=request("/mcp",{"jsonrpc":"2.0","id":1,"method":method,"params":params or {}})
            assert status==200
            return result
        before=self.new_record()
        self.button("Board settings")
        self.observe(name="MCP config")
        self.native("scrollIntoView",queryName="Allow agent access",queryType="CheckBox")
        allow_agent=self.wait(lambda:self.find(name="Allow agent access",type="CheckBox"),5)
        self.act("click",allow_agent)
        self.wait(lambda:self.new_record()["agentAccess"] is True)
        tools=mcp("tools/list")["result"]["tools"]
        assert len(tools)==8 and not any(re.search("approve|accept|commit",t["name"]) for t in tools)
        for method in ("accept","commit"):
            assert request("/agent/rpc",{"method":method,"payload":{"boardId":self.state["boardId"],"role":"human","actor":"human","approved":True}})[0]==403
        current=self.new_record()
        response=mcp("tools/call",{"name":"hierarchy.propose_merge","arguments":{
            "boardId":self.state["boardId"],"expectedRevision":current["board"]["revision"],
            "sourceId":"apps","targetId":"tools","idempotencyKey":self.cfg["runId"]+"-native-agent"}})
        assert response["result"]["isError"] is False
        proposal=response["result"]["structuredContent"]["result"]
        assert self.new_record()==current,"Agent proposal committed without approval"

        self.native("scrollIntoView",queryName="Refresh boards",queryType="Button")
        refresh_boards=self.wait(lambda:self.find(name="Refresh boards",type="Button"),5)
        self.act("invoke",refresh_boards)

        self.native("scrollIntoView",queryNameContains="Change requests",queryType="Button")
        change_requests=self.wait(lambda:self.find(type="Button",contains="Change requests"),5)
        self.act("invoke",change_requests)

        review_name="Review proposal ID "+proposal["id"]
        self.native("scrollIntoView",queryName=review_name,queryType="Button")
        review_proposal=self.wait(lambda:self.find(name=review_name,type="Button"),5)
        self.act("invoke",review_proposal)

        self.native("scrollIntoView",queryName="Reject proposal",queryType="Button")
        reject_proposal=self.wait(lambda:self.find(name="Reject proposal",type="Button"),5)
        self.act("invoke",reject_proposal)

        self.wait(lambda:any(p["id"]==proposal["id"] and p["status"]=="rejected" for p in self.record("agent-rejected")["proposals"]))

        self.native("scrollIntoView",queryName="Board settings",queryType="Button")
        board_settings=self.wait(lambda:self.find(name="Board settings",type="Button"),5)
        self.act("invoke",board_settings)

        self.native("scrollIntoView",queryName="Allow agent access",queryType="CheckBox")
        allow_agent=self.wait(lambda:self.find(name="Allow agent access",type="CheckBox"),5)
        self.act("click",allow_agent)
        self.wait(lambda:self.new_record()["agentAccess"] is False)
        assert self.new_record()==before
        assert request("/agent/rpc",{"method":"listBoards"})[1]["result"]==[]
        self.gate("native_agent_mcp",{"enableDisable":True,"proposalRejectedInUi":True,"directCommitAndApprovalDenied":True,"descriptorOwnerCredentialAbsent":True})

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--config",required=True)
    p.add_argument("--mode",choices=("all","native","connected"),default="all")
    a=p.parse_args()
    d=Driver(a.config)
    try:
        assert d.state=={"serial":0},"A run cannot be replayed; preserve receipts and use a new evidence directory"
        expected=d.cfg["candidate"]["installedExeSha256"].lower()
        assert hashlib.sha256(Path(d.cfg["appPath"]).read_bytes()).hexdigest()==expected,"Installed artifact identity mismatch"
        if a.mode in ("all","native"):d.run_native()
        if a.mode in ("all","connected"):
            d.active_gate="connected_ctrl_c"
            from connected import run
            run(d)
        d.report["result"]="SETUP_PASS" if all(g["status"]=="PASS" for g in d.report["gates"].values()) else "SETUP_PARTIAL"
        d.report["importedBoard"]={"id":d.state.get("boardId"),"name":d.state.get("boardName")}
        d.save()
        return 0
    except Exception as e:d.fail(a.mode,e);return 1

if __name__=="__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())
