"""Static UIA query safety contracts; no Windows API or application execution."""
import unittest
from pathlib import Path

SOURCE=Path(__file__).with_name("NativeUi.cs").read_text(encoding="utf-8-sig")
DRIVER=Path(__file__).with_name("acceptance.py").read_text(encoding="utf-8-sig")

def section(text,start,end):
    if text.count(start)!=1 or text.count(end)!=1:
        raise AssertionError("UIA query source boundaries changed; review tests")
    begin=text.index(start);finish=text.index(end,begin+len(start))
    return text[begin:finish]

class UiaQuerySourceSafetyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.select=section(SOURCE,"    static AutomationElement Select(","    static ControlType QueryControlType(")
        cls.query=section(SOURCE,"    static object QueryOne(","    static bool WaitForForeground(")
        cls.choice=section(SOURCE,"    static AutomationElement[] ChoiceMatches(","    static bool TrySetChoiceValue(")
        start=DRIVER.index("    def find(self, name=None, type=None, automationId=None, cls=None, contains=None):")
        end=DRIVER.index("    def act(self, action, el, **kw):",start)
        cls.find=DRIVER[start:end]

    def test_routine_find_uses_direct_query_not_full_tree(self):
        self.assertIn('self.native("query",**query)["element"]',self.find)
        self.assertNotIn("self.tree()",self.find)

    def test_query_is_bounded_exact_and_skips_stale_candidates(self):
        self.assertIn("for(int attempt=0;attempt<5;attempt++)",self.query)
        self.assertIn("root.FindAll(TreeScope.Descendants,condition)",self.query)
        self.assertIn("catch(ElementNotAvailableException)",self.query)
        self.assertIn("if(found.Count==1)",self.query)
        self.assertIn("if(found.Count>1)throw",self.query)
        self.assertIn("current.IsOffscreen",self.query)

    def test_action_reacquisition_keeps_exact_runtime_identity(self):
        self.assertIn("root.FindAll(TreeScope.Descendants,condition)",self.select)
        self.assertIn("if(Rid(candidate)==rid)",self.select)
        self.assertIn("if(found.Count!=1)throw",self.select)
        self.assertNotIn("Elements(root)",self.select)

    def test_choice_lookup_no_longer_walks_raw_app_tree(self):
        self.assertIn("root.FindAll(TreeScope.Descendants,condition)",self.choice)
        self.assertNotIn("Elements(root)",self.choice)
        self.assertIn("allowed.Contains(c.ProcessId)",self.choice)

if __name__=="__main__":
    unittest.main()
