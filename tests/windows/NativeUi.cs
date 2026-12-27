// Windows UIA bridge for the acceptance harness. No process termination API.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;

public static class NativeUi {
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 2000000 };
    static Dictionary<string,object> Req;
    delegate bool EnumProc(IntPtr h, IntPtr p);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr p);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder b, int n);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder b, int n);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll",SetLastError=true)] static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
    [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO { public uint Size,Flags; public IntPtr Active,Focus,Capture,MenuOwner,MoveSize,Caret; public RECT CaretRect; }
    static object FocusInfo() { var i=new GUITHREADINFO();i.Size=(uint)Marshal.SizeOf(i);bool ok=GetGUIThreadInfo(0,ref i);return new {available=ok,active=i.Active.ToInt64(),focus=i.Focus.ToInt64(),focusRoot=GetAncestor(i.Focus,2).ToInt64()}; }
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int command);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flag);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
    [DllImport("user32.dll",SetLastError=true)] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll",SetLastError=true)] static extern bool GetCursorPos(out POINT point);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
    [DllImport("user32.dll",SetLastError=true)] static extern uint SendInput(uint count,INPUT[] inputs,int size);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int virtualKey);
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint Type; public INPUTUNION U; }
    [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT Mouse; [FieldOffset(0)] public KEYBDINPUT Key; }
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int X,Y; public uint Data,Flags,Time; public UIntPtr Extra; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort Vk,Scan; public uint Flags,Time; public UIntPtr Extra; }
    [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool AttachConsole(uint pid);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool FreeConsole();
    [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint GetConsoleProcessList(uint[] pids, uint length);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool GenerateConsoleCtrlEvent(uint evt, uint group);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateFile(string path,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool ReadConsoleOutputCharacter(IntPtr output, StringBuilder buffer, uint count, COORD at, out uint read);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetConsoleScreenBufferInfo(IntPtr output, out CSBI info);
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X,Y; public POINT(int x,int y) { X=x;Y=y; } }
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left,Top,Right,Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct COORD { public short X,Y; }
    [StructLayout(LayoutKind.Sequential)] struct SMALLRECT { public short Left,Top,Right,Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct CSBI { public COORD Size,Cursor; public short Attributes; public SMALLRECT Window; public COORD MaxSize; }
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetNumberOfConsoleInputEvents(IntPtr input,out uint count);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool WriteConsoleInputW(IntPtr input,CONSOLE_INPUT[] records,uint count,out uint written);
    [StructLayout(LayoutKind.Explicit,Size=20)] struct CONSOLE_INPUT {
        [FieldOffset(0)] public ushort Type;
        [FieldOffset(4)] public int Down;
        [FieldOffset(8)] public ushort Repeat;
        [FieldOffset(10)] public ushort Vk;
        [FieldOffset(12)] public ushort Scan;
        [FieldOffset(14)] public ushort Character;
        [FieldOffset(16)] public uint State;
    }
    static string S(string k) { return Convert.ToString(Req[k]); }
    static int I(string k) { return Convert.ToInt32(Req[k]); }
    static object Get(Dictionary<string,object> d, string k) { object v; return d.TryGetValue(k,out v)?v:null; }
    static string Text(IntPtr h,bool cls) { var b=new StringBuilder(512); if(cls)GetClassName(h,b,b.Capacity);else GetWindowText(h,b,b.Capacity);return b.ToString(); }
    static Process Verify(Dictionary<string,object> identity) {
        var p=Process.GetProcessById(Convert.ToInt32(identity["pid"]));
        IntPtr retained=p.Handle; // Keep this process object valid through normal exit.
        string expected=Path.GetFullPath(Convert.ToString(identity["exe"]));
        if(!String.Equals(p.MainModule.FileName,expected,StringComparison.OrdinalIgnoreCase))throw new Exception("Executable identity mismatch");
        var started=DateTime.Parse(Convert.ToString(identity["startedUtc"]),null,System.Globalization.DateTimeStyles.AdjustToUniversal).ToUniversalTime();
        if(Math.Abs((p.StartTime.ToUniversalTime()-started).TotalMilliseconds)>2)throw new Exception("Process creation identity mismatch");
        return p;
    }
    static Dictionary<string,object> Identity(Process p) {
        return new Dictionary<string,object>{{"pid",p.Id},{"exe",p.MainModule.FileName},{"startedUtc",p.StartTime.ToUniversalTime().ToString("o")}};
    }
    static Process Target() { return Verify((Dictionary<string,object>)Req["identity"]); }
    static IntPtr Window(Process p) {
        IntPtr h=new IntPtr(Convert.ToInt64(Req["hwnd"])); uint pid;
        if(!IsWindow(h))throw new Exception("Window no longer exists");
        GetWindowThreadProcessId(h,out pid);
        if(pid!=p.Id)throw new Exception("Window owner mismatch");
        return h;
    }
    static List<object> Windows(Process p) {
        var result=new List<object>();
        EnumWindows(delegate(IntPtr h,IntPtr ignored) {
            uint pid;GetWindowThreadProcessId(h,out pid);if(pid!=p.Id)return true;
            RECT r;GetWindowRect(h,out r);
            result.Add(new {hwnd=h.ToInt64(),pid=pid,title=Text(h,false),className=Text(h,true),visible=IsWindowVisible(h),minimized=IsIconic(h),
                rect=new[]{r.Left,r.Top,r.Right-r.Left,r.Bottom-r.Top},foreground=GetForegroundWindow()==h});
            return true;
        },IntPtr.Zero);
        return result;
    }
    static string Rid(AutomationElement el) { return String.Join(".",el.GetRuntimeId()); }
    static List<AutomationElement> Elements(AutomationElement root) {
        var list=new List<AutomationElement>();var stack=new Stack<AutomationElement>();stack.Push(root);
        var deadline=DateTime.UtcNow.AddSeconds(8);
        while(stack.Count>0) {
            if(list.Count>=1200 || DateTime.UtcNow>deadline)throw new Exception("UIA tree bound exceeded");
            var el=stack.Pop();list.Add(el);var children=new List<AutomationElement>();
            for(var c=(Req.ContainsKey("raw") ? TreeWalker.RawViewWalker : TreeWalker.ControlViewWalker).GetFirstChild(el);c!=null;c=(Req.ContainsKey("raw") ? TreeWalker.RawViewWalker : TreeWalker.ControlViewWalker).GetNextSibling(c))children.Add(c);
            for(int i=children.Count-1;i>=0;i--)stack.Push(children[i]);
        }
        return list;
    }
    static object ElementInfo(AutomationElement el) {
        var c=el.Current; var b=c.BoundingRectangle;object pattern;
        string value=null;
        if(!c.IsPassword && el.TryGetCurrentPattern(ValuePattern.Pattern,out pattern))value=((ValuePattern)pattern).Current.Value;
        if(value!=null && value.Length>400)value=value.Substring(0,400);
        return new {rid=Rid(el),name=c.Name,type=c.ControlType.ProgrammaticName.Replace("ControlType.",""),className=c.ClassName,automationId=c.AutomationId,
            enabled=c.IsEnabled,offscreen=c.IsOffscreen,focused=c.HasKeyboardFocus,rect=b.IsEmpty ? null : new[]{b.X,b.Y,b.Width,b.Height},
            value=value,patterns=el.GetSupportedPatterns().Select(x=>x.ProgrammaticName).ToArray()};
    }
    static string Sha256Utf8(string value) {
        using(var sha=SHA256.Create())return String.Concat(sha.ComputeHash(Encoding.UTF8.GetBytes(value)).Select(b=>b.ToString("x2")));
    }
    static object ObservationInfo(AutomationElement el) {
        // Read-only state witness. Deliberately omits runtime ID/rectangle/patterns so
        // an offscreen observation cannot be reused as an actionable element token.
        // Large text is witnessed by exact UTF-8 byte length + SHA-256 rather than
        // serialized in full through the helper.
        var c=el.Current;object pattern;string value=null;
        if(!c.IsPassword && el.TryGetCurrentPattern(ValuePattern.Pattern,out pattern))value=((ValuePattern)pattern).Current.Value;
        string preview=value;
        if(preview!=null && preview.Length>400)preview=preview.Substring(0,400);
        int? utf8Length=value==null ? (int?)null : Encoding.UTF8.GetByteCount(value);
        string sha256=value==null ? null : Sha256Utf8(value);
        return new {name=c.Name,type=c.ControlType.ProgrammaticName.Replace("ControlType.",""),className=c.ClassName,
            automationId=c.AutomationId,enabled=c.IsEnabled,offscreen=c.IsOffscreen,value=preview,
            valueUtf8Length=utf8Length,valueSha256=sha256};
    }
    static AutomationElement Select(AutomationElement root) {
        string rid=S("rid");
        Condition condition=Req.ContainsKey("name")
            ? (Condition)new PropertyCondition(AutomationElement.NameProperty,S("name"))
            : Condition.TrueCondition;
        AutomationElementCollection candidates;
        try { candidates=root.FindAll(TreeScope.Descendants,condition); }
        catch(ElementNotAvailableException) { throw new Exception("Observed UIA provider changed before action; no input sent"); }
        var found=new List<AutomationElement>();
        for(int i=0;i<candidates.Count;i++) {
            try {
                var candidate=candidates[i];
                if(Rid(candidate)==rid)found.Add(candidate);
            } catch(ElementNotAvailableException) { }
        }
        if(found.Count!=1)throw new Exception("Observed UIA element is no longer uniquely available; no input sent");
        var current=found[0].Current;
        if(Req.ContainsKey("name") && current.Name!=S("name"))throw new Exception("UIA name changed; no input sent");
        if(!current.IsEnabled)throw new Exception("UIA element is disabled; no input sent");
        return found[0];
    }
    static ControlType QueryControlType(string name) {
        switch(name) {
            case "Button": return ControlType.Button;
            case "ComboBox": return ControlType.ComboBox;
            case "Edit": return ControlType.Edit;
            case "Text": return ControlType.Text;
            case "Group": return ControlType.Group;
            case "ListItem": return ControlType.ListItem;
            case "CheckBox": return ControlType.CheckBox;
            case "Window": return ControlType.Window;
            default: throw new Exception("Unsupported UIA query control type");
        }
    }
    static object QueryOne(AutomationElement root) {
        var conditions=new List<Condition>();
        conditions.Add(new PropertyCondition(AutomationElement.IsEnabledProperty,true));
        if(Req.ContainsKey("queryName"))
            conditions.Add(new PropertyCondition(AutomationElement.NameProperty,S("queryName")));
        if(Req.ContainsKey("queryAutomationId"))
            conditions.Add(new PropertyCondition(AutomationElement.AutomationIdProperty,S("queryAutomationId")));
        if(Req.ContainsKey("queryType"))
            conditions.Add(new PropertyCondition(AutomationElement.ControlTypeProperty,QueryControlType(S("queryType"))));
        Condition condition=conditions.Count==1?conditions[0]:new AndCondition(conditions.ToArray());
        string cls=Req.ContainsKey("queryClassContains")?S("queryClassContains"):null;
        string contains=Req.ContainsKey("queryNameContains")?S("queryNameContains"):null;
        for(int attempt=0;attempt<5;attempt++) {
            var found=new List<object>();
            try {
                var candidates=root.FindAll(TreeScope.Descendants,condition);
                for(int i=0;i<candidates.Count;i++) {
                    try {
                        var candidate=candidates[i];var current=candidate.Current;var rect=current.BoundingRectangle;
                        if(current.IsOffscreen||rect.IsEmpty||rect.Width<=0||rect.Height<=0)continue;
                        if(cls!=null&&!current.ClassName.Contains(cls))continue;
                        if(contains!=null&&!current.Name.Contains(contains))continue;
                        found.Add(ElementInfo(candidate));
                    } catch(ElementNotAvailableException) { }
                }
            } catch(ElementNotAvailableException) { }
            if(found.Count==1)return new {element=found[0],attempts=attempt+1};
            if(found.Count>1)throw new Exception("UIA query is ambiguous; no input sent");
            Thread.Sleep(100);
        }
        throw new Exception("UIA query did not resolve one stable control");
    }
    static object ObserveOne(AutomationElement root) {
        // Observation may include an offscreen control, but returns no runtime ID and
        // performs no focus, scrolling, pointer, keyboard, selection or value mutation.
        var conditions=new List<Condition>();
        conditions.Add(new PropertyCondition(AutomationElement.IsEnabledProperty,true));
        if(Req.ContainsKey("queryName"))
            conditions.Add(new PropertyCondition(AutomationElement.NameProperty,S("queryName")));
        if(Req.ContainsKey("queryAutomationId"))
            conditions.Add(new PropertyCondition(AutomationElement.AutomationIdProperty,S("queryAutomationId")));
        if(Req.ContainsKey("queryType"))
            conditions.Add(new PropertyCondition(AutomationElement.ControlTypeProperty,QueryControlType(S("queryType"))));
        Condition condition=conditions.Count==1?conditions[0]:new AndCondition(conditions.ToArray());
        string cls=Req.ContainsKey("queryClassContains")?S("queryClassContains"):null;
        string contains=Req.ContainsKey("queryNameContains")?S("queryNameContains"):null;
        for(int attempt=0;attempt<5;attempt++) {
            var found=new List<object>();
            try {
                var candidates=root.FindAll(TreeScope.Descendants,condition);
                for(int i=0;i<candidates.Count;i++) {
                    try {
                        var candidate=candidates[i];var current=candidate.Current;
                        if(cls!=null&&!current.ClassName.Contains(cls))continue;
                        if(contains!=null&&!current.Name.Contains(contains))continue;
                        found.Add(ObservationInfo(candidate));
                    } catch(ElementNotAvailableException) { }
                }
            } catch(ElementNotAvailableException) { }
            if(found.Count==1)return new {element=found[0],attempts=attempt+1};
            if(found.Count>1)throw new Exception("UIA observation is ambiguous; no input sent");
            Thread.Sleep(100);
        }
        throw new Exception("UIA observation did not resolve one stable control");
    }
    static object ScrollOneIntoView(AutomationElement root, IntPtr h) {
        // Viewport-only navigation for one exact enabled UIA target. This path never
        // returns an actionable runtime ID and never sends pointer/keyboard/value input.
        var conditions=new List<Condition>();
        conditions.Add(new PropertyCondition(AutomationElement.IsEnabledProperty,true));
        if(Req.ContainsKey("queryName"))
            conditions.Add(new PropertyCondition(AutomationElement.NameProperty,S("queryName")));
        if(Req.ContainsKey("queryAutomationId"))
            conditions.Add(new PropertyCondition(AutomationElement.AutomationIdProperty,S("queryAutomationId")));
        if(Req.ContainsKey("queryType"))
            conditions.Add(new PropertyCondition(AutomationElement.ControlTypeProperty,QueryControlType(S("queryType"))));
        Condition condition=conditions.Count==1?conditions[0]:new AndCondition(conditions.ToArray());
        string cls=Req.ContainsKey("queryClassContains")?S("queryClassContains"):null;
        string contains=Req.ContainsKey("queryNameContains")?S("queryNameContains"):null;
        var found=new List<AutomationElement>();
        try {
            var candidates=root.FindAll(TreeScope.Descendants,condition);
            for(int i=0;i<candidates.Count;i++) {
                try {
                    var candidate=candidates[i];var current=candidate.Current;
                    if(cls!=null&&!current.ClassName.Contains(cls))continue;
                    if(contains!=null&&!current.Name.Contains(contains))continue;
                    found.Add(candidate);
                } catch(ElementNotAvailableException) { }
            }
        } catch(ElementNotAvailableException) {
            throw new Exception("Scroll target provider changed before scrolling; no scroll sent");
        }
        if(found.Count!=1)throw new Exception(found.Count>1 ? "Scroll target is ambiguous; no scroll sent" : "Scroll target did not resolve one enabled control");
        if(GetForegroundWindow()!=h)throw new Exception("Scroll target lost foreground; no scroll sent");
        object pattern;
        if(!found[0].TryGetCurrentPattern(ScrollItemPattern.Pattern,out pattern))throw new Exception("Element does not support ScrollItem");
        ((ScrollItemPattern)pattern).ScrollIntoView();
        var deadline=DateTime.UtcNow.AddSeconds(4);
        while(DateTime.UtcNow<deadline) {
            try {
                var current=found[0].Current;var rect=current.BoundingRectangle;
                if(!current.IsOffscreen&&!rect.IsEmpty&&rect.Width>0&&rect.Height>0)
                    return new {scrolled=true,element=ObservationInfo(found[0])};
            } catch(ElementNotAvailableException) {
                throw new Exception("Scroll target provider changed after scrolling");
            }
            Thread.Sleep(100);
        }
        throw new Exception("Scroll target did not become visible");
    }
    static bool WaitForForeground(IntPtr h,int milliseconds) {
        if(GetForegroundWindow()==h)return true;
        var deadline=DateTime.UtcNow.AddMilliseconds(milliseconds);
        while(DateTime.UtcNow<deadline) {
            Thread.Sleep(25);
            if(GetForegroundWindow()==h)return true;
        }
        return false;
    }
    static void Foreground(IntPtr h) {
        if(IsIconic(h))ShowWindow(h,9);
        SetForegroundWindow(h);
        Thread.Sleep(120);
        if(GetForegroundWindow()!=h) {
            AutomationElement.FromHandle(h).SetFocus();Thread.Sleep(120);
        }
        if(!WaitForForeground(h,2000))throw new Exception("Target did not acquire foreground; no input sent");
    }
    static void PointGuard(IntPtr h,int x,int y) {
        var hit=WindowFromPoint(new POINT(x,y));
        if(GetAncestor(hit,2)!=h)throw new Exception("Input point is occluded or outside target window");
    }
    static void PositionPointer(IntPtr h,int x,int y) {
        // A drag can observe a short foreground transition even after a successful
        // preflight. Wait without sending input; never reactivate or move the pointer
        // while another window owns foreground.
        if(!WaitForForeground(h,400))
            throw new Exception("Pointer target did not regain foreground; no new button input sent");
        PointGuard(h,x,y);
        if(!SetCursorPos(x,y))
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(),"Pointer positioning failed; no new button input sent");
        POINT actual;
        if(!GetCursorPos(out actual))
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(),"Pointer position could not be verified; no new button input sent");
        if(actual.X!=x || actual.Y!=y)throw new Exception("Pointer did not reach the requested position; no new button input sent");
        if(!WaitForForeground(h,400))
            throw new Exception("Pointer target did not regain foreground after positioning; no new button input sent");
        PointGuard(h,actual.X,actual.Y);
    }
    static HashSet<int> AllowedChoiceProcesses(AutomationElement combo) {
        var allowed=new HashSet<int>();
        if(!Req.ContainsKey("allowedProcessIds"))throw new Exception("Choice request lacks verified provider ownership");
        var values=(System.Collections.IEnumerable)Req["allowedProcessIds"];
        foreach(object value in values) {
            int pid=Convert.ToInt32(value);
            if(pid<=0)throw new Exception("Invalid allowed provider process");
            allowed.Add(pid);
            if(allowed.Count>32)throw new Exception("Allowed provider process set exceeds bound");
        }
        if(allowed.Count==0 || !allowed.Contains(combo.Current.ProcessId))
            throw new Exception("Combo provider is outside the verified app process set");
        return allowed;
    }
    static AutomationElement[] ChoiceMatches(AutomationElement root, AutomationElement combo, string value, HashSet<int> allowed) {
        var found=new Dictionary<string,AutomationElement>();
        Action<AutomationElement> add = delegate(AutomationElement candidate) {
            try {
                var c=candidate.Current;
                if(c.ControlType==ControlType.ListItem && c.Name==value && c.IsEnabled && allowed.Contains(c.ProcessId))
                    found[Rid(candidate)]=candidate;
            } catch(ElementNotAvailableException) { }
        };
        var condition=new AndCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.ListItem),
            new PropertyCondition(AutomationElement.NameProperty,value),
            new PropertyCondition(AutomationElement.IsEnabledProperty,true));
        try {
            var local=root.FindAll(TreeScope.Descendants,condition);
            for(int i=0;i<local.Count;i++)add(local[i]);
        } catch(ElementNotAvailableException) { }
        if(found.Count==0) {
            // Chromium/WebView can host a reopened native <select> popup in another
            // WebView2 child. Search exact enabled options across only the freshly
            // ownership-verified app process set; unrelated desktop providers are excluded.
            try {
                var desktop=AutomationElement.RootElement.FindAll(TreeScope.Descendants,condition);
                for(int i=0;i<desktop.Count;i++)add(desktop[i]);
            } catch(ElementNotAvailableException) { }
        }
        return found.Values.ToArray();
    }
    static string CurrentChoiceValue(AutomationElement root,string name,HashSet<int> allowed,out string runtimeId) {
        runtimeId=null;
        var condition=new AndCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.ComboBox),
            new PropertyCondition(AutomationElement.NameProperty,name),
            new PropertyCondition(AutomationElement.IsEnabledProperty,true));
        var found=new List<AutomationElement>();
        try {
            var candidates=root.FindAll(TreeScope.Descendants,condition);
            for(int i=0;i<candidates.Count;i++) {
                try {
                    var candidate=candidates[i];
                    if(allowed.Contains(candidate.Current.ProcessId))found.Add(candidate);
                } catch(ElementNotAvailableException) { }
            }
        } catch(ElementNotAvailableException) { return null; }
        if(found.Count==0)return null;
        if(found.Count>1)throw new Exception("Choice postcondition is ambiguous");
        object pattern;
        if(!found[0].TryGetCurrentPattern(ValuePattern.Pattern,out pattern))
            throw new Exception("Current choice has no observable value");
        runtimeId=Rid(found[0]);
        return ((ValuePattern)pattern).Current.Value;
    }
    static bool TrySetChoiceValue(AutomationElement combo,string value) {
        object pattern;
        if(!combo.TryGetCurrentPattern(ValuePattern.Pattern,out pattern))return false;
        var vp=(ValuePattern)pattern;
        if(vp.Current.IsReadOnly)return false;
        vp.SetValue(value);
        var deadline=DateTime.UtcNow.AddSeconds(4);
        while(vp.Current.Value!=value && DateTime.UtcNow<deadline)Thread.Sleep(100);
        return vp.Current.Value==value;
    }
    static bool TryKeyboardChoice(IntPtr h, AutomationElement combo,string value) {
        if(!Req.ContainsKey("keyboardValues"))return false;
        var values=((System.Collections.IEnumerable)Req["keyboardValues"]).Cast<object>().Select(x=>Convert.ToString(x)).ToArray();
        if(values.Length<1||values.Length>32||values.Any(x=>String.IsNullOrEmpty(x)||x.Length>240)||values.Distinct().Count()!=values.Length)
            throw new Exception("Keyboard choice order is invalid; no key input sent");
        int target=Array.IndexOf(values,value);
        if(target<0)throw new Exception("Keyboard choice target is absent from verified order; no key input sent");
        object pattern;
        if(!combo.TryGetCurrentPattern(ValuePattern.Pattern,out pattern))return false;
        var vp=(ValuePattern)pattern;
        string before=vp.Current.Value;
        if(Array.IndexOf(values,before)<0)throw new Exception("Current combo value is outside verified order; no key input sent");
        if(before==value)return true;
        if(combo.TryGetCurrentPattern(ExpandCollapsePattern.Pattern,out pattern)) {
            var xp=(ExpandCollapsePattern)pattern;
            if(xp.Current.ExpandCollapseState==ExpandCollapseState.Expanded)xp.Collapse();
        }
        Foreground(h);
        combo.SetFocus();Thread.Sleep(100);
        if(!combo.Current.HasKeyboardFocus)throw new Exception("Combo did not acquire keyboard focus; no key input sent");
        if(vp.Current.Value!=before)throw new Exception("Combo value changed before guarded key input");
        var virtualKeys=new List<ushort>();virtualKeys.Add(0x24); // HOME establishes index 0.
        for(int i=0;i<target;i++)virtualKeys.Add(0x28); // DOWN to the exact verified index.
        var inputs=new List<INPUT>();
        foreach(ushort vk in virtualKeys) {
            var down=new INPUT();down.Type=1;down.U.Key.Vk=vk;inputs.Add(down);
            var up=down;up.U.Key.Flags=2;inputs.Add(up);
        }
        if(inputs.Count==0||SendInput((uint)inputs.Count,inputs.ToArray(),Marshal.SizeOf(typeof(INPUT)))!=(uint)inputs.Count)
            throw new Exception("Guarded combo key input was incomplete; do not replay");
        var deadline=DateTime.UtcNow.AddSeconds(4);
        while(vp.Current.Value!=value && DateTime.UtcNow<deadline)Thread.Sleep(100);
        return vp.Current.Value==value;
    }
    static object IdleConsole(string action) {
        var owner=Target();
        FreeConsole();
        if(!AttachConsole((uint)owner.Id))throw new Exception("AttachConsole failed for idle test host");
        try {
            uint[] members=new uint[32];uint count=GetConsoleProcessList(members,(uint)members.Length);
            if(count!=2)throw new Exception("Idle console contains foreign or active processes");
            var actual=members.Take((int)count).ToArray();
            if(!actual.Contains((uint)owner.Id)||!actual.Contains((uint)Process.GetCurrentProcess().Id))
                throw new Exception("Idle console membership drift");
            IntPtr console=GetConsoleWindow();
            if(console==IntPtr.Zero || (Req.ContainsKey("consoleWindow") && console.ToInt64()!=Convert.ToInt64(Req["consoleWindow"])))
                throw new Exception("Console identity drift");
            if(action=="consoleExitIdle") {
                string prompt=S("idlePrompt");
                if(prompt.Length<3||prompt.Length>80||prompt.Any(c=>Char.IsControl(c)))throw new Exception("Invalid idle prompt witness");
                IntPtr input=CreateFile("CONIN$",0xC0000000,3,IntPtr.Zero,3,0,IntPtr.Zero);
                IntPtr output=CreateFile("CONOUT$",0x80000000,3,IntPtr.Zero,3,0,IntPtr.Zero);
                if(input==new IntPtr(-1)||output==new IntPtr(-1))throw new Exception("Console input/output unavailable");
                try {
                    uint queued;CSBI info;uint read;
                    if(!GetNumberOfConsoleInputEvents(input,out queued)||queued!=0)throw new Exception("Console has pending input; no input sent");
                    if(!GetConsoleScreenBufferInfo(output,out info)||info.Cursor.X!=prompt.Length)throw new Exception("Console is not at the empty idle prompt; no input sent");
                    var line=new StringBuilder(prompt.Length+1);var at=new COORD();at.Y=info.Cursor.Y;
                    if(!ReadConsoleOutputCharacter(output,line,(uint)prompt.Length,at,out read)||read!=prompt.Length||line.ToString()!=prompt)
                        throw new Exception("Idle prompt differs or contains user input; no input sent");
                    var records=new List<CONSOLE_INPUT>();
                    foreach(char c in "exit\r") {
                        var key=new CONSOLE_INPUT{Type=1,Down=1,Repeat=1,Vk=(ushort)Char.ToUpperInvariant(c),Character=c};
                        records.Add(key);key.Down=0;records.Add(key);
                    }
                    uint written;
                    if(!WriteConsoleInputW(input,records.ToArray(),(uint)records.Count,out written)||written!=records.Count)
                        throw new Exception("Console exit input incomplete; do not replay");
                } finally {CloseHandle(input);CloseHandle(output);}
                return new {idleMembershipVerified=true,consoleWindow=console.ToInt64(),exitCommandSent=true,windowOrTabCloseUsed=false};
            }
            return new {idleMembershipVerified=true,consoleWindow=console.ToInt64(),members=actual};
        } finally { FreeConsole(); }
    }
    static object ConsoleAction(string action) {
        var node=Target();var owner=Verify((Dictionary<string,object>)Req["consoleIdentity"]);
        FreeConsole();
        if(!AttachConsole((uint)owner.Id))throw new Exception("AttachConsole failed: "+Marshal.GetLastWin32Error());
        try {
            uint[] members=new uint[32];uint count=GetConsoleProcessList(members,(uint)members.Length);
            if(count==0 || count>members.Length)throw new Exception("Console membership unavailable or unbounded");
            var actual=members.Take((int)count).ToArray();
            var allowed=new uint[]{(uint)owner.Id,(uint)node.Id,(uint)Process.GetCurrentProcess().Id};
            if(!actual.Contains((uint)owner.Id)||!actual.Contains((uint)node.Id)||actual.Except(allowed).Any())throw new Exception("Console contains unverified processes");
            if(action=="consoleRead") {
                IntPtr output=CreateFile("CONOUT$",0x80000000,3,IntPtr.Zero,3,0,IntPtr.Zero);CSBI info;
                if(output==new IntPtr(-1))throw new Exception("Verified console output could not be opened");
                try {
                if(!GetConsoleScreenBufferInfo(output,out info))throw new Exception("Console buffer unavailable");
                int length=Math.Min(60000,info.Size.X*(info.Cursor.Y+1));uint read;var b=new StringBuilder(length+1);
                if(!ReadConsoleOutputCharacter(output,b,(uint)length,new COORD(),out read))throw new Exception("Console text unavailable");
                var m=System.Text.RegularExpressions.Regex.Matches(b.ToString(),@"http://127\.0\.0\.1:[0-9]+/#access=[a-f0-9]{64}");
                if(m.Count!=1)throw new Exception("Expected one owner URL in the verified console");
                return new {members=actual,consoleWindow=GetConsoleWindow().ToInt64(),ownerUrl=m[0].Value};
                } finally { CloseHandle(output); }
            }
            if(!SetConsoleCtrlHandler(IntPtr.Zero,true))throw new Exception("Could not protect acceptance helper from Ctrl+C");
            IntPtr retainedNodeHandle=node.Handle; // Retain a verified handle before the process exits.
            if(!GenerateConsoleCtrlEvent(0,0))throw new Exception("CTRL_C_EVENT dispatch failed");
            bool exited=node.WaitForExit(12000);
            return new {members=actual,consoleWindow=GetConsoleWindow().ToInt64(),eventName="CTRL_C_EVENT",attachedNormalConsole=true,nodeExited=exited,nodeExitCode=exited?(int?)node.ExitCode:null};
        } finally { FreeConsole(); }
    }
    // Installed UX #56 only: a single physical digit-key sequence for a
    // newly empty, nonpassword search input. Unlike KEYEVENTF_UNICODE/VK_PACKET,
    // top-row VK_0..VK_9 produces ordinary keyboard events for React/WebView2.
    // No clipboard, global hotkey, text from owner data, paste or retry.
    static object TypeSearchDigits(AutomationElement root, AutomationElement target, IntPtr h) {
        string text=S("value");
        if(!System.Text.RegularExpressions.Regex.IsMatch(text ?? "", @"^[0-9]{16}$"))
            throw new Exception("Search digit input must be exactly sixteen decimal digits; no input sent");
        var c=target.Current;
        if(c.ControlType!=ControlType.Edit || c.Name!="Search items and categories" ||
           c.IsPassword || !c.IsEnabled || c.IsOffscreen)
            throw new Exception("Search digit target is not the expected enabled Edit; no input sent");
        object pattern;
        if(!target.TryGetCurrentPattern(ValuePattern.Pattern,out pattern))
            throw new Exception("Search digit target has no ValuePattern; no input sent");
        var old=(ValuePattern)pattern;
        if(old.Current.IsReadOnly || old.Current.Value!="")
            throw new Exception("Search digit target is not an empty writable field; no input sent");
        Foreground(h);
        target.SetFocus();Thread.Sleep(100);
        if(GetForegroundWindow()!=h || !target.Current.HasKeyboardFocus)
            throw new Exception("Search digit input did not acquire exact foreground and focus; no input sent");
        // Avoid Ctrl/Alt/Shift/Windows modifiers that can turn a numeric key
        // into a shortcut or punctuation. No synthetic modifier is pressed.
        foreach(int key in new int[]{0x10,0x11,0x12,0x5B,0x5C}) {
            if((GetAsyncKeyState(key)&0x8000)!=0)
                throw new Exception("Modifier key is down; no digit input sent");
        }
        var events=new List<INPUT>();
        foreach(char digit in text) {
            ushort vk=(ushort)(0x30+(digit-'0'));
            var down=new INPUT();down.Type=1;down.U.Key.Vk=vk;events.Add(down);
            var up=down;up.U.Key.Flags=2;events.Add(up);
        }
        uint sent=SendInput((uint)events.Count,events.ToArray(),Marshal.SizeOf(typeof(INPUT)));
        if(sent!=(uint)events.Count)
            throw new Exception("Physical digit input was incomplete; do not replay");
        // A React onChange can rebind WebView2's provider. Never assume the
        // earlier element's ValuePattern still reflects the rendered input.
        var condition=new AndCondition(
            new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Edit),
            new PropertyCondition(AutomationElement.NameProperty,"Search items and categories"));
        var deadline=DateTime.UtcNow.AddSeconds(5);
        string observed=null,provider=null;
        string originalProvider=Rid(target);
        while(DateTime.UtcNow<deadline) {
            var matches=new List<AutomationElement>();
            try {
                var candidates=root.FindAll(TreeScope.Descendants,condition);
                for(int i=0;i<candidates.Count;i++) {
                    try {
                        var e=candidates[i];var state=e.Current;
                        if(state.IsEnabled && !state.IsOffscreen && state.HasKeyboardFocus)
                            matches.Add(e);
                    } catch(ElementNotAvailableException) { }
                }
            } catch(ElementNotAvailableException) { }
            if(matches.Count>1)
                throw new Exception("Search digit provider is ambiguous after input; no replay");
            if(matches.Count==1) {
                object currentPattern;
                if(!matches[0].TryGetCurrentPattern(ValuePattern.Pattern,out currentPattern))
                    throw new Exception("Search digit current provider has no ValuePattern; no replay");
                provider=Rid(matches[0]);
                observed=((ValuePattern)currentPattern).Current.Value ?? "";
                if(observed==text) {
                    if(GetForegroundWindow()!=h)
                        throw new Exception("Search digit provider confirmed text but lost foreground; no replay");
                    return new {action="typeSearchDigits",completed=true,sent=sent,
                        valueUtf8Length=Encoding.UTF8.GetByteCount(observed),
                        valueSha256=Sha256Utf8(observed),
                        providerRebound=provider!=originalProvider,
                        foregroundVerified=GetForegroundWindow()==h,
                        focusedVerified=true};
                }
            }
            Thread.Sleep(100);
        }
        string actual=observed ?? "";
        throw new Exception("Physical digit search postcondition mismatch; sent="+sent+
            "; expectedBytes="+Encoding.UTF8.GetByteCount(text)+
            "; expectedSha256="+Sha256Utf8(text)+
            "; observedBytes="+Encoding.UTF8.GetByteCount(actual)+
            "; observedSha256="+Sha256Utf8(actual)+
            "; providerRebound="+(provider!=null && provider!=originalProvider)+
            "; foreground="+(GetForegroundWindow()==h));
    }

    static object Run() {
        string action=S("action");
        if(action=="consoleCtrlC"||action=="consoleRead")return ConsoleAction(action);
        if(action=="consoleInspectIdle"||action=="consoleExitIdle")return IdleConsole(action);
        if(action=="consoleWindowGone")return new {gone=!IsWindow(new IntPtr(Convert.ToInt64(Req["consoleWindow"])))};
        var p=Target();
        if(action=="windows")return new {identity=Identity(p),windows=Windows(p),foreground=GetForegroundWindow().ToInt64(),focus=FocusInfo()};
        IntPtr h=Window(p);
        if(action=="foreground")return new {foreground=GetForegroundWindow().ToInt64(),isTarget=GetForegroundWindow()==h,focus=FocusInfo()};
        if(action=="activate"){Foreground(h);return new {foreground=GetForegroundWindow().ToInt64(),isTarget=true};}
        var root=AutomationElement.FromHandle(h);
        if(action=="maximize") {
            // Exact process/start-time/HWND ownership was verified above. This
            // changes only that native window's display state, never app data.
            Foreground(h);
            object windowObject;
            if(!root.TryGetCurrentPattern(WindowPattern.Pattern,out windowObject))
                throw new Exception("Owned target has no WindowPattern; no maximize input sent");
            var pattern=(WindowPattern)windowObject;
            if(!pattern.Current.CanMaximize || pattern.Current.IsModal ||
               pattern.Current.WindowInteractionState!=WindowInteractionState.ReadyForUserInteraction)
                throw new Exception("Owned target is not safely maximizable; no maximize input sent");
            if(pattern.Current.WindowVisualState!=WindowVisualState.Maximized)
                pattern.SetWindowVisualState(WindowVisualState.Maximized);
            var deadline=DateTime.UtcNow.AddSeconds(4);
            while(pattern.Current.WindowVisualState!=WindowVisualState.Maximized &&
                  DateTime.UtcNow<deadline)Thread.Sleep(100);
            if(pattern.Current.WindowVisualState!=WindowVisualState.Maximized)
                throw new Exception("Owned target did not confirm maximized state");
            if(GetForegroundWindow()!=h)
                throw new Exception("Owned maximized target lost foreground; no UI input may follow");
            RECT rect;
            if(!GetWindowRect(h,out rect) || rect.Right<=rect.Left || rect.Bottom<=rect.Top)
                throw new Exception("Maximized window bounds unavailable");
            return new {maximized=true,foregroundVerified=true,
                windowWidth=rect.Right-rect.Left,windowHeight=rect.Bottom-rect.Top};
        }
        if(action=="observe")return ObserveOne(root);
        if(action=="scrollIntoView")return ScrollOneIntoView(root,h);
        if(action=="query")return QueryOne(root);
        if(action=="tree")return new {hwnd=h.ToInt64(),elements=Elements(root).Select(ElementInfo).ToArray()};
        if(action=="screenshot") {
            RECT r;GetWindowRect(h,out r);
            using(var b=new Bitmap(r.Right-r.Left,r.Bottom-r.Top))using(var g=Graphics.FromImage(b)) {
                var dc=g.GetHdc();bool ok;
                try{ok=PrintWindow(h,dc,2);}finally{g.ReleaseHdc(dc);}
                if(!ok)throw new Exception("PrintWindow failed");
                b.Save(S("path"),ImageFormat.Png);
            }return new {saved=true};
        }
        if(action=="close") {
            object pattern;
            if(!root.TryGetCurrentPattern(WindowPattern.Pattern,out pattern))throw new Exception("No normal WindowPattern.Close");
            ((WindowPattern)pattern).Close();return new {normalCloseRequested=true};
        }
        if(action=="drag") {
            Foreground(h);int x=I("x"),y=I("y"),tx=I("toX"),ty=I("toY");PointGuard(h,x,y);PointGuard(h,tx,ty);
            PositionPointer(h,x,y);mouse_event(2,0,0,0,UIntPtr.Zero);
            try{for(int i=1;i<=24;i++){PositionPointer(h,x+(tx-x)*i/24,y+(ty-y)*i/24);Thread.Sleep(18);}}
            // Release only the button this drag already pressed, even on guard failure.
            finally{mouse_event(4,0,0,0,UIntPtr.Zero);}
            return new {dragged=true};
        }
        if(action=="keys") {
            Foreground(h);var keys=((System.Collections.IEnumerable)Req["keys"]).Cast<object>().Select(x=>Convert.ToByte(x)).ToArray();
            if(keys.Length<1||keys.Length>4||keys.Contains((byte)91)||keys.Contains((byte)92))throw new Exception("Unsupported key sequence");
            foreach(byte k in keys)keybd_event(k,0,0,UIntPtr.Zero);
            for(int i=keys.Length-1;i>=0;i--)keybd_event(keys[i],0,2,UIntPtr.Zero);
            return new {sent=true};
        }
        var el=Select(root);object pat;
        if(action=="typeSearchDigits")return TypeSearchDigits(root,el,h);
        if(action=="choose") {
            if(el.Current.ControlType!=ControlType.ComboBox)throw new Exception("Choice target is not a combo box");
            string value=S("value");
            if(value.Length>240)throw new Exception("Choice label exceeds bound");
            // The driver has just opened this witnessed combo with guarded input.
            // Re-activating the window can dismiss WebView2's native select popup.
            if(GetForegroundWindow()!=h)throw new Exception("Choice target lost foreground; no selection input sent");
            var allowedChoiceProcesses=AllowedChoiceProcesses(el);
            if(!el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern,out pat))throw new Exception("No combo expansion pattern");
            var expansion=(ExpandCollapsePattern)pat;
            if(expansion.Current.ExpandCollapseState!=ExpandCollapseState.Expanded)expansion.Expand();
            AutomationElement option=null;
            var deadline=DateTime.UtcNow.AddSeconds(4);
            while(DateTime.UtcNow<deadline) {
                var matches=ChoiceMatches(root,el,value,allowedChoiceProcesses);
                if(matches.Length>1)throw new Exception("Choice is ambiguous; no selection input sent");
                if(matches.Length==1){option=matches[0];break;}
                Thread.Sleep(100);
            }
            string method;
            if(option!=null) {
                if(option.TryGetCurrentPattern(SelectionItemPattern.Pattern,out pat)) {
                    ((SelectionItemPattern)pat).Select();method="SelectionItemPattern";
                } else if(option.TryGetCurrentPattern(InvokePattern.Pattern,out pat)) {
                    ((InvokePattern)pat).Invoke();method="InvokePattern";
                } else throw new Exception("Choice exposes no selection pattern");
            } else {
                // Prefer non-keyboard UIA input. If Chromium exposes neither a unique
                // option nor a writable value, allow one deterministic combo-local
                // keyboard sequence whose exact option order came from the persisted board.
                if(TrySetChoiceValue(el,value))method="ValuePattern";
                else if(TryKeyboardChoice(h,el,value))method="GuardedKeyboard";
                else throw new Exception("Expanded choice was unavailable and guarded combo selection did not reach the exact target");
            }
            string choiceName=el.Current.Name;
            string initialRid=Rid(el);
            string observed=null,currentRid=null;
            var selectionDeadline=DateTime.UtcNow.AddSeconds(8);
            // React can replace the <select> provider after a successful selection.
            // Re-resolve the current unique owned ComboBox for the exact label and
            // observe only its ValuePattern; never replay the selection mutation.
            while(DateTime.UtcNow<selectionDeadline) {
                observed=CurrentChoiceValue(root,choiceName,allowedChoiceProcesses,out currentRid);
                if(observed==value)break;
                Thread.Sleep(100);
            }
            if(observed!=value) {
                string safeObserved=observed ?? "";
                throw new Exception(
                    "Selected choice did not match current control; expectedBytes="+Encoding.UTF8.GetByteCount(value)+
                    "; expectedSha256="+Sha256Utf8(value)+
                    "; observedBytes="+Encoding.UTF8.GetByteCount(safeObserved)+
                    "; observedSha256="+Sha256Utf8(safeObserved)+
                    "; providerRebound="+(currentRid!=null && currentRid!=initialRid));
            }
            return new {
                action=action,completed=true,selectedName=value,method=method,
                postconditionProviderRebound=currentRid!=initialRid,
                postconditionValueUtf8Length=Encoding.UTF8.GetByteCount(observed),
                postconditionValueSha256=Sha256Utf8(observed)
            };
        }
        if(action=="typeText") {
            string text=S("value");
            if(el.Current.ControlType!=ControlType.Edit || el.Current.IsPassword || text.Length>1024 || text.Any(c=>Char.IsControl(c)))throw new Exception("Unsupported native text target/value");
            Foreground(h);el.SetFocus();Thread.Sleep(100);
            if(!el.Current.HasKeyboardFocus)throw new Exception("Edit did not acquire keyboard focus");
            var input=new List<INPUT>();
            var ctrlDown=new INPUT();ctrlDown.Type=1;ctrlDown.U.Key.Vk=17;input.Add(ctrlDown);
            var aDown=new INPUT();aDown.Type=1;aDown.U.Key.Vk=65;input.Add(aDown);
            var aUp=aDown;aUp.U.Key.Flags=2;input.Add(aUp);
            var ctrlUp=ctrlDown;ctrlUp.U.Key.Flags=2;input.Add(ctrlUp);
            foreach(char c in text) {
                var down=new INPUT();down.Type=1;down.U.Key.Scan=c;down.U.Key.Flags=4;input.Add(down);
                var up=down;up.U.Key.Flags=6;input.Add(up);
            }
            uint sent=SendInput((uint)input.Count,input.ToArray(),Marshal.SizeOf(typeof(INPUT)));
            if(sent!=input.Count)throw new Exception("Native text input was incomplete");
            object valuePatternObject;
            if(!el.TryGetCurrentPattern(ValuePattern.Pattern,out valuePatternObject))throw new Exception("Typed edit has no observable ValuePattern postcondition");
            var valuePattern=(ValuePattern)valuePatternObject;
            var typedDeadline=DateTime.UtcNow.AddSeconds(4);
            while(valuePattern.Current.Value!=text && DateTime.UtcNow<typedDeadline)Thread.Sleep(100);
            string observed=valuePattern.Current.Value ?? "";
            if(observed!=text) {
                int expectedBytes=Encoding.UTF8.GetByteCount(text);
                int observedBytes=Encoding.UTF8.GetByteCount(observed);
                throw new Exception(
                    "Typed edit postcondition mismatch; sent="+sent+
                    "; expectedBytes="+expectedBytes+
                    "; expectedSha256="+Sha256Utf8(text)+
                    "; observedBytes="+observedBytes+
                    "; observedSha256="+Sha256Utf8(observed)+
                    "; focused="+el.Current.HasKeyboardFocus+
                    "; foreground="+(GetForegroundWindow()==h));
            }
            return new {
                action=action,completed=true,sent=sent,
                selectionEvents=4,textEvents=text.Length*2,
                valueUtf8Length=Encoding.UTF8.GetByteCount(observed),
                valueSha256=Sha256Utf8(observed),
                focused=el.Current.HasKeyboardFocus,
                foreground=GetForegroundWindow()==h
            };
        } else if(action=="invoke") {
            if(!el.TryGetCurrentPattern(InvokePattern.Pattern,out pat))throw new Exception("Element does not support Invoke");
            ((InvokePattern)pat).Invoke();
        } else if(action=="setValue") {
            if(!el.TryGetCurrentPattern(ValuePattern.Pattern,out pat))throw new Exception("Element does not support Value");
            ((ValuePattern)pat).SetValue(S("value"));
        } else if(action=="select") {
            if(!el.TryGetCurrentPattern(SelectionItemPattern.Pattern,out pat))throw new Exception("Element does not support SelectionItem");
            ((SelectionItemPattern)pat).Select();
        } else if(action=="expand") {
            if(!el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern,out pat))throw new Exception("Element does not support ExpandCollapse");
            ((ExpandCollapsePattern)pat).Expand();
        } else if(action=="click") {
            Foreground(h);var pt=el.GetClickablePoint();PositionPointer(h,(int)pt.X,(int)pt.Y);
            mouse_event(2,0,0,0,UIntPtr.Zero);mouse_event(4,0,0,0,UIntPtr.Zero);
        } else throw new Exception("Unknown native action");
        return new {action=action,completed=true};
    }
    [MTAThread] public static int Main(string[] args) {
        if(args.Length!=2)return 3;
        int exit=0;object result;
        try {
            if(File.Exists(args[1]))return 3;
            if(new FileInfo(args[0]).Length>262144)throw new Exception("Request size bound exceeded");
            Req=Json.Deserialize<Dictionary<string,object>>(File.ReadAllText(args[0],Encoding.UTF8));result=new {ok=true,result=Run()};
        }
        catch(Exception e){exit=2;result=new {ok=false,error=e.GetType().Name+": "+e.Message};}
        File.WriteAllText(args[1],Json.Serialize(result),new UTF8Encoding(false));return exit;
    }
}
