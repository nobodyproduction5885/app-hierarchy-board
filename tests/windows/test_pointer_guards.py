"""Static C# pointer-safety checks, not Windows API or installed-app acceptance.

These source-contract tests run without moving the pointer. Windows compilation and
an actual native/connected repeat remain required for the revised helper.
"""
import re
import unittest
from pathlib import Path

SOURCE = Path(__file__).with_name("NativeUi.cs")


def section(text, start, end):
    """Require unique boundaries so a moved guard cannot silently escape inspection."""
    if text.count(start) != 1 or text.count(end) != 1:
        raise AssertionError("Pointer safety source boundaries changed; review the checks")
    begin = text.index(start)
    finish = text.index(end, begin + len(start))
    return text[begin:finish]


class PointerSourceSafetyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = SOURCE.read_text(encoding="utf-8-sig")
        cls.guard = section(cls.source, "    static void PositionPointer(", "    static HashSet<int> AllowedChoiceProcesses(")

    def test_windows_failures_and_clamped_positions_are_checked(self):
        self.assertIn('SetLastError=true)] static extern bool SetCursorPos(', self.source)
        self.assertIn('SetLastError=true)] static extern bool GetCursorPos(', self.source)
        self.assertRegex(self.guard, r'if\(!SetCursorPos\(x,y\)\)\s+throw ')
        self.assertRegex(self.guard, r'if\(!GetCursorPos\(out actual\)\)\s+throw ')
        self.assertRegex(self.guard, r'if\(actual.X!=x \|\| actual.Y!=y\)throw ')

    def test_no_unchecked_cursor_position_calls_remain(self):
        # Exactly one P/Invoke declaration and one checked invocation in the helper.
        self.assertEqual(len(re.findall(r'\bSetCursorPos\(', self.source)), 2)
        self.assertEqual(len(re.findall(r'\bGetCursorPos\(', self.source)), 2)
        self.assertNotIn('mouse_event(', self.guard)

    def test_foreground_and_actual_hit_target_are_rechecked(self):
        self.assertEqual(self.guard.count('if(!WaitForForeground(h,400))'), 2)
        self.assertLess(self.guard.index('if(!WaitForForeground(h,400))'), self.guard.index('PointGuard(h,x,y);'))
        self.assertLess(self.guard.index('PointGuard(h,x,y);'), self.guard.index('if(!SetCursorPos'))
        self.assertLess(self.guard.index('if(!GetCursorPos'), self.guard.rindex('if(!WaitForForeground(h,400))'))
        self.assertLess(self.guard.rindex('if(!WaitForForeground(h,400))'), self.guard.index('PointGuard(h,actual.X,actual.Y);'))
        self.assertNotIn('SetForegroundWindow(', self.guard)
        self.assertNotIn('SetFocus(', self.guard)

    def test_drag_checks_start_and_each_move_and_releases_button(self):
        drag = section(self.source, '        if(action=="drag") {', '        if(action=="keys") {')
        self.assertLess(drag.index('PositionPointer(h,x,y);'), drag.index('mouse_event(2,'))
        self.assertIn('try{for(int i=1;i<=24;i++){PositionPointer(h,', drag)
        self.assertIn('finally{mouse_event(4,0,0,0,UIntPtr.Zero);}', drag)
        self.assertEqual(drag.count('mouse_event(2,'), 1)

    def test_click_checks_actual_pointer_before_button_input(self):
        click = section(self.source, '        } else if(action=="click") {', '        } else throw new Exception("Unknown native action");')
        self.assertLess(click.index('PositionPointer(h,(int)pt.X,(int)pt.Y);'), click.index('mouse_event(2,'))
        self.assertNotIn('SetCursorPos(', click)


if __name__ == "__main__":
    unittest.main()
