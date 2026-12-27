"""Static C# combo-choice safety checks; no UI input or Windows execution."""
import unittest
from pathlib import Path

SOURCE = Path(__file__).with_name("NativeUi.cs")
DRIVER = Path(__file__).with_name("acceptance.py")

def section(text, start, end):
    if text.count(start) != 1 or text.count(end) != 1:
        raise AssertionError("Choice safety source boundaries changed; review the checks")
    begin=text.index(start)
    finish=text.index(end,begin+len(start))
    return text[begin:finish]

class ChoiceSourceSafetyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source=SOURCE.read_text(encoding="utf-8-sig")
        cls.driver=DRIVER.read_text(encoding="utf-8-sig")
        cls.allowed=section(cls.source,"    static HashSet<int> AllowedChoiceProcesses(","    static AutomationElement[] ChoiceMatches(")
        cls.matches=section(cls.source,"    static AutomationElement[] ChoiceMatches(","    static bool TrySetChoiceValue(")
        cls.value=section(cls.source,"    static bool TrySetChoiceValue(","    static object IdleConsole(")
        cls.observation=section(cls.source,"    static object ObservationInfo(","    static AutomationElement Select(")
        cls.observe=section(cls.source,"    static object ObserveOne(","    static object ScrollOneIntoView(")
        cls.scroll=section(cls.source,"    static object ScrollOneIntoView(","    static bool WaitForForeground(")
        cls.choose=section(cls.source,'        if(action=="choose") {','        if(action=="typeText") {')
        cls.type_text=section(cls.source,'        if(action=="typeText") {','        } else if(action=="invoke") {')
        cls.choice_postcondition=section(cls.source,"    static string CurrentChoiceValue(","    static bool TrySetChoiceValue(")

    def test_offscreen_observation_is_read_only_and_non_actionable(self):
        self.assertIn("offscreen=c.IsOffscreen",self.observation)
        self.assertIn("valueUtf8Length",self.observation)
        self.assertIn("valueSha256",self.observation)
        self.assertIn("Sha256Utf8(value)",self.observation)
        self.assertNotIn("rid=",self.observation)
        self.assertNotIn("Rid(",self.observation)
        self.assertNotIn("SetFocus",self.observe)
        self.assertNotIn("mouse_event",self.observe)
        self.assertNotIn("SendInput",self.observe)
        self.assertNotIn("SelectionItemPattern",self.observe)
        self.assertNotIn("ValuePattern",self.observe)
        self.assertNotIn("IsOffscreen||",self.observe)
        self.assertEqual(self.driver.count('self.observe(name="Import behavior",type="ComboBox")["value"]=="New board"'),2)
        self.assertIn('self.observe(name="JSON data",type="Edit")',self.driver)
        self.assertIn("expected_sha=hashlib.sha256(expected_bytes).hexdigest()",self.driver)
        self.assertNotIn('json.loads(text)==read_json(self.cfg["importPath"])',self.driver)

    def test_schema_summary_uses_expandcollapse_not_invoke(self):
        self.assertIn('self.act("expand",schema_summary)',self.driver)
        self.assertIn('self.find(name="Validation schema JSON",type="Edit")',self.driver)
        self.assertNotIn('self.button("Optional validation schema")',self.driver)

    def test_schema_editor_scroll_is_bounded_and_non_input(self):
        self.assertIn('self.native("scrollIntoView",queryName="Validation schema JSON",queryType="Edit")',self.driver)
        self.assertIn("ScrollItemPattern.Pattern",self.scroll)
        self.assertIn("ScrollIntoView()",self.scroll)
        self.assertIn('if(GetForegroundWindow()!=h)throw',self.scroll)
        self.assertIn("found.Count!=1",self.scroll)
        self.assertIn("!current.IsOffscreen",self.scroll)
        self.assertNotIn("SetFocus",self.scroll)
        self.assertNotIn("mouse_event",self.scroll)
        self.assertNotIn("SendInput",self.scroll)
        self.assertNotIn("SelectionItemPattern",self.scroll)
        self.assertNotIn("ValuePattern",self.scroll)
        self.assertNotIn("InvokePattern",self.scroll)

    def test_import_approval_reuses_bounded_scroll_then_visible_invoke(self):
        self.assertIn('self.wait(lambda:self.observe(name="Approve import",type="Button"),10)',self.driver)
        self.assertIn('self.native("scrollIntoView",queryName="Approve import",queryType="Button")',self.driver)
        self.assertIn('approve_import=self.wait(lambda:self.find(name="Approve import",type="Button"),5)',self.driver)
        self.assertIn('self.act("invoke",approve_import)',self.driver)
        self.assertNotIn('self.button("Approve import")',self.driver)

    def test_imported_board_postconditions_use_observation_and_visible_rename(self):
        self.assertIn('self.observe(name="Board",type="ComboBox")["value"]==b["name"]+" · "+bid',self.driver)
        self.assertIn('self.native("scrollIntoView",queryName="Rename board",queryType="Button")',self.driver)
        self.assertIn('rename_board=self.wait(lambda:self.find(name="Rename board",type="Button"),5)',self.driver)
        self.assertIn('self.act("invoke",rename_board)',self.driver)
        self.assertIn('self.observe(name="Board",type="ComboBox")["value"]==unique+" · "+bid',self.driver)
        self.assertNotIn('self.find(name="Board",type="ComboBox")["value"]==b["name"]+" · "+bid',self.driver)

    def test_agent_settings_use_observation_and_visible_checkbox_path(self):
        self.assertIn('case "CheckBox": return ControlType.CheckBox;',self.source)
        self.assertIn('self.observe(name="MCP config")',self.driver)
        self.assertEqual(self.driver.count('self.native("scrollIntoView",queryName="Allow agent access",queryType="CheckBox")'),2)
        self.assertEqual(self.driver.count('self.wait(lambda:self.find(name="Allow agent access",type="CheckBox"),5)'),2)
        self.assertEqual(self.driver.count('self.act("click",allow_agent)'),2)
        self.assertNotIn('self.find(name="MCP config")',self.driver)

    def test_agent_review_controls_scroll_before_visible_action(self):
        self.assertIn('self.native("scrollIntoView",queryName="Refresh boards",queryType="Button")',self.driver)
        self.assertIn('refresh_boards=self.wait(lambda:self.find(name="Refresh boards",type="Button"),5)',self.driver)
        self.assertIn('self.act("invoke",refresh_boards)',self.driver)
        self.assertIn('self.native("scrollIntoView",queryNameContains="Change requests",queryType="Button")',self.driver)
        self.assertIn('change_requests=self.wait(lambda:self.find(type="Button",contains="Change requests"),5)',self.driver)
        self.assertIn('self.act("invoke",change_requests)',self.driver)
        self.assertIn('review_name="Review proposal ID "+proposal["id"]',self.driver)
        self.assertIn('self.native("scrollIntoView",queryName=review_name,queryType="Button")',self.driver)
        self.assertIn('review_proposal=self.wait(lambda:self.find(name=review_name,type="Button"),5)',self.driver)
        self.assertIn('self.act("invoke",review_proposal)',self.driver)
        self.assertIn('self.native("scrollIntoView",queryName="Reject proposal",queryType="Button")',self.driver)
        self.assertIn('reject_proposal=self.wait(lambda:self.find(name="Reject proposal",type="Button"),5)',self.driver)
        self.assertIn('self.act("invoke",reject_proposal)',self.driver)
        self.assertIn('self.native("scrollIntoView",queryName="Board settings",queryType="Button")',self.driver)
        self.assertIn('board_settings=self.wait(lambda:self.find(name="Board settings",type="Button"),5)',self.driver)
        self.assertIn('self.act("invoke",board_settings)',self.driver)
        self.assertNotIn('self.button("Refresh boards")',self.driver)
        self.assertNotIn('self.button("Reject proposal")',self.driver)

    def test_planning_drag_scrolls_view_controls_before_pointer_input(self):
        self.assertIn('self.native("scrollIntoView",queryName="Canvas",queryType="Button")',self.driver)
        self.assertIn('canvas_view=self.wait(lambda:self.find(name="Canvas",type="Button"),5)',self.driver)
        self.assertIn('self.act("invoke",canvas_view)',self.driver)
        self.assertIn('self.native("scrollIntoView",queryName="Fit board",queryType="Button")',self.driver)
        self.assertIn('fit_board=self.wait(lambda:self.find(name="Fit board",type="Button"),5)',self.driver)
        self.assertIn('self.act("invoke",fit_board)',self.driver)
        self.assertNotIn('self.button("Canvas")',self.driver)
        self.assertNotIn('self.button("Fit board")',self.driver)

    def test_planning_child_scrolls_into_view_before_drag_coordinates(self):
        self.assertIn('queryName="demo-calendar, Item, ID repo-planner"',self.driver)
        self.assertIn('queryClassContains="canvas-item-handle"',self.driver)
        self.assertIn('head=self.wait(lambda:self.find(',self.driver)
        self.assertIn('child=self.wait(lambda:self.find(',self.driver)
        drag_at=self.driver.index('self.native("drag",x=px,y=py,toX=px+12,toY=py+16)')
        scroll_at=self.driver.index('"scrollIntoView",\n            queryName="demo-calendar, Item, ID repo-planner"')
        self.assertLess(scroll_at,drag_at)

    def test_move_workflow_scrolls_before_every_action(self):
        self.assertIn('self.native("scrollIntoView",queryName=label,queryType="ComboBox")',self.driver)
        self.assertIn('combo=self.wait(lambda:self.find(name=label,type="ComboBox"),5)',self.driver)
        self.assertGreaterEqual(self.driver.count('self.native("scrollIntoView",queryName="Move selected nodes",queryType="Button")'),2)
        self.assertGreaterEqual(self.driver.count('move_selected=self.wait(lambda:self.find(name="Move selected nodes",type="Button"),5)'),2)
        self.assertIn('self.native("scrollIntoView",queryName="Cancel",queryType="Button")',self.driver)
        self.assertIn('cancel_move=self.wait(lambda:self.find(name="Cancel",type="Button"),5)',self.driver)
        self.assertIn('self.act("invoke",cancel_move)',self.driver)
        self.assertIn('self.native("scrollIntoView",queryName="Create proposal",queryType="Button")',self.driver)
        self.assertIn('create_proposal=self.wait(lambda:self.find(name="Create proposal",type="Button"),5)',self.driver)
        self.assertIn('self.act("invoke",create_proposal)',self.driver)
        self.assertIn('self.native("scrollIntoView",queryName="Approve change",queryType="Button")',self.driver)
        self.assertIn('approve_change=self.wait(lambda:self.find(name="Approve change",type="Button"),5)',self.driver)
        self.assertIn('self.act("invoke",approve_change)',self.driver)
        self.assertNotIn('self.button("Move selected nodes")',self.driver)

    def test_merge_workflow_scrolls_before_actions_and_observes_default_target(self):
        self.assertIn('queryName="Applications, Category, ID apps"',self.driver)
        self.assertIn('queryClassContains="canvas-category-handle"',self.driver)
        self.assertIn('applications=self.wait(lambda:self.find(',self.driver)
        self.assertIn('self.act("click",applications)',self.driver)
        self.assertIn('self.native("scrollIntoView",queryName="Merge category",queryType="Button")',self.driver)
        self.assertIn('merge_category=self.wait(lambda:self.find(name="Merge category",type="Button"),5)',self.driver)
        self.assertIn('self.act("invoke",merge_category)',self.driver)
        self.assertIn('self.observe(name="Merge into",type="ComboBox")["value"]=="Developer tools · tools"',self.driver)
        self.assertIn('self.native("scrollIntoView",queryName="Cancel",queryType="Button")',self.driver)
        self.assertIn('cancel_merge=self.wait(lambda:self.find(name="Cancel",type="Button"),5)',self.driver)
        self.assertIn('self.act("invoke",cancel_merge)',self.driver)
        self.assertIn('self.native("scrollIntoView",queryName="Create proposal",queryType="Button")',self.driver)
        self.assertIn('create_proposal=self.wait(lambda:self.find(name="Create proposal",type="Button"),5)',self.driver)
        self.assertIn('self.act("invoke",create_proposal)',self.driver)
        self.assertIn('self.native("scrollIntoView",queryName="Approve change",queryType="Button")',self.driver)
        self.assertIn('approve_change=self.wait(lambda:self.find(name="Approve change",type="Button"),5)',self.driver)
        self.assertIn('self.act("invoke",approve_change)',self.driver)
        self.assertIn('self.native("scrollIntoView",queryName="Undo",queryType="Button")',self.driver)
        self.assertIn('undo_button=self.wait(lambda:self.find(name="Undo",type="Button"),5)',self.driver)
        self.assertIn('self.act("invoke",undo_button)',self.driver)
        self.assertIn('self.native("scrollIntoView",queryName="Redo",queryType="Button")',self.driver)
        self.assertIn('redo_button=self.wait(lambda:self.find(name="Redo",type="Button"),5)',self.driver)
        self.assertIn('self.act("invoke",redo_button)',self.driver)
        self.assertNotIn('self.button("Merge category")',self.driver)

    def test_type_text_requires_exact_value_postcondition_without_retry(self):
        self.assertEqual(self.type_text.count("SendInput("),1)
        self.assertNotIn("keybd_event(",self.type_text)
        self.assertIn("ctrlDown.U.Key.Vk=17",self.type_text)
        self.assertIn("aDown.U.Key.Vk=65",self.type_text)
        self.assertIn("selectionEvents=4",self.type_text)
        self.assertIn("textEvents=text.Length*2",self.type_text)
        self.assertIn("ValuePattern.Pattern",self.type_text)
        self.assertIn("while(valuePattern.Current.Value!=text",self.type_text)
        self.assertIn("if(observed!=text)",self.type_text)
        self.assertIn("expectedSha256",self.type_text)
        self.assertIn("observedSha256",self.type_text)
        self.assertIn("focused=",self.type_text)
        self.assertIn("foreground=",self.type_text)
        self.assertNotIn(".SetValue(",self.type_text)
        self.assertIn('typed_schema=self.act("typeText",schema_edit,value=schema_value)',self.driver)
        self.assertIn('typed_schema["selectionEvents"]==4',self.driver)
        self.assertIn('typed_schema["textEvents"]==len(schema_value)*2',self.driver)
        self.assertIn('typed_schema["sent"]==typed_schema["selectionEvents"]+typed_schema["textEvents"]',self.driver)
        self.assertIn('typed_schema["valueUtf8Length"]==len(schema_bytes)',self.driver)
        self.assertIn('typed_schema["valueSha256"]==hashlib.sha256(schema_bytes).hexdigest()',self.driver)

    def test_choice_postcondition_rebinds_current_owned_combo_without_retry(self):
        self.assertIn("ControlType.ComboBox",self.choice_postcondition)
        self.assertIn("AutomationElement.NameProperty,name",self.choice_postcondition)
        self.assertIn("AutomationElement.IsEnabledProperty,true",self.choice_postcondition)
        self.assertIn("allowed.Contains(candidate.Current.ProcessId)",self.choice_postcondition)
        self.assertIn("if(found.Count>1)throw",self.choice_postcondition)
        self.assertIn("ValuePattern.Pattern",self.choice_postcondition)
        self.assertIn("CurrentChoiceValue(root,choiceName,allowedChoiceProcesses,out currentRid)",self.choose)
        self.assertIn("providerRebound",self.choose)
        self.assertNotIn("Select(",self.choice_postcondition)
        self.assertNotIn("SendInput(",self.choice_postcondition)
        self.assertNotIn(".SetValue(",self.choice_postcondition)
        self.assertIn('choice_result=self.act("choose",combo,value=value,allowedProcessIds=allowed,**extra)',self.driver)
        self.assertIn('self.observe(name=label,type="ComboBox")["value"]==value',self.driver)

    def test_restart_selection_uses_observation_and_visible_undo(self):
        self.assertIn('self.wait(lambda:self.observe(name="Board",type="ComboBox"),20)',self.driver)
        self.assertIn('board_observation=self.observe(name="Board",type="ComboBox")',self.driver)
        self.assertIn('choice_result=self.choose("Board",label)',self.driver)
        self.assertIn('choice_result["postconditionValueSha256"]==hashlib.sha256(label.encode("utf-8")).hexdigest()',self.driver)
        self.assertIn('self.observe(name="Board",type="ComboBox")["value"]==label',self.driver)
        self.assertIn('self.native("scrollIntoView",queryName="Undo",queryType="Button")',self.driver)
        self.assertIn('restart_undo=self.wait(lambda:self.find(name="Undo",type="Button"),5)',self.driver)
        self.assertIn('self.act("invoke",restart_undo)',self.driver)

    def test_popup_lookup_is_exact_and_provider_scoped(self):
        self.assertIn('Req["allowedProcessIds"]',self.allowed)
        self.assertIn("allowed.Count>32",self.allowed)
        self.assertIn("allowed.Contains(combo.Current.ProcessId)",self.allowed)
        self.assertIn("ControlType.ListItem",self.matches)
        self.assertIn("c.Name==value",self.matches)
        self.assertIn("c.IsEnabled",self.matches)
        self.assertIn("allowed.Contains(c.ProcessId)",self.matches)
        self.assertIn("AutomationElement.RootElement.FindAll",self.matches)
        self.assertNotIn("AutomationElement.ProcessIdProperty,processId",self.matches)

    def test_offscreen_flag_is_not_treated_as_option_absence(self):
        self.assertNotIn("IsOffscreen",self.matches)

    def test_ambiguous_option_never_mutates_selection(self):
        self.assertIn('if(matches.Length>1)throw new Exception("Choice is ambiguous; no selection input sent")',self.choose)
        self.assertLess(self.choose.index("if(matches.Length>1)"),self.choose.index("SelectionItemPattern"))

    def test_value_fallback_requires_writable_provider_and_exact_postcondition(self):
        self.assertIn("if(vp.Current.IsReadOnly)return false;",self.value)
        self.assertIn("vp.SetValue(value);",self.value)
        self.assertIn("return vp.Current.Value==value;",self.value)
        self.assertIn("TrySetChoiceValue(el,value)",self.choose)
        self.assertIn("AllowedChoiceProcesses(el)",self.choose)


    def test_driver_supplies_fresh_verified_owned_process_set(self):
        start=self.driver.index("    def choose(self,label,value,keyboardValues=None):")
        end=self.driver.index("    def complete_moves(self):",start)
        choose=self.driver[start:end]
        self.assertIn('own=self.ownership()',choose)
        self.assertIn('self.process_identity(p)',choose)
        self.assertIn('allowed.append(p["ProcessId"])',choose)
        self.assertIn('len(allowed)<=32',choose)
        self.assertIn('allowedProcessIds=allowed',choose)

    def test_guarded_keyboard_fallback_is_bounded_and_exact(self):
        keyboard=section(self.source,"    static bool TryKeyboardChoice(","    static object IdleConsole(")
        self.assertIn('Req["keyboardValues"]',keyboard)
        self.assertIn("values.Length>32",keyboard)
        self.assertIn("values.Distinct().Count()!=values.Length",keyboard)
        self.assertIn("Array.IndexOf(values,value)",keyboard)
        self.assertIn("Array.IndexOf(values,before)",keyboard)
        self.assertIn("combo.SetFocus()",keyboard)
        self.assertIn("HasKeyboardFocus",keyboard)
        self.assertIn("virtualKeys.Add(0x24)",keyboard)
        self.assertIn("virtualKeys.Add(0x28)",keyboard)
        self.assertIn("SendInput(",keyboard)
        self.assertIn("return vp.Current.Value==value",keyboard)
        self.assertNotIn("mouse_event(",keyboard)

    def test_driver_supplies_persisted_category_order_for_move_only(self):
        start=self.driver.index("    @staticmethod\n    def category_choices(board):")
        end=self.driver.index("    @staticmethod\n    def board_content",start)
        move=self.driver[start:end]
        self.assertIn('values=["Unsorted / board root"]+[path(n)+" · "+n["id"] for n in board["nodes"] if n["kind"]=="container"]',move)
        self.assertIn('len(values)==len(set(values))',move)
        self.assertEqual(move.count('keyboardValues=choices'),2)
        self.assertIn('choices.count("Developer tools · tools")==1',move)

    def test_choice_action_has_no_mouse_fallback_and_requires_final_value(self):
        self.assertNotIn("mouse_event(",self.choose)
        self.assertIn('if(GetForegroundWindow()!=h)throw',self.choose)
        self.assertIn('expansion.Current.ExpandCollapseState!=ExpandCollapseState.Expanded',self.choose)
        self.assertIn("TryKeyboardChoice(h,el,value)",self.choose)
        self.assertIn("Selected choice did not match",self.choose)

if __name__=="__main__":
    unittest.main()
