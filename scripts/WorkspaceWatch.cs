using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace HierarchyBoard.Maintenance {
    // A change notification stays signaled until rearmed. Never rearm it in a window.
    public sealed class WorkspaceWatch : SafeHandleMinusOneIsInvalid {
        private WorkspaceWatch() : base(true) { }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern WorkspaceWatch FindFirstChangeNotificationW(string path, bool subtree, uint filter);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern uint WaitForSingleObject(WorkspaceWatch handle, uint milliseconds);
        [DllImport("kernel32.dll")]
        private static extern bool FindCloseChangeNotification(IntPtr handle);

        public static WorkspaceWatch Open(string directory) {
            // File and directory names, size and last write. Reads don't signal the watch.
            var watch = FindFirstChangeNotificationW(directory, false, 1 | 2 | 8 | 16);
            if (watch.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
            return watch;
        }

        public void AssertQuiet() {
            var state = WaitForSingleObject(this, 0);
            if (state == 0) throw new IOException("WORKSPACE_DIRECTORY_CHANGED");
            if (state != 258) throw new Win32Exception(Marshal.GetLastWin32Error());
        }

        protected override bool ReleaseHandle() { return FindCloseChangeNotification(handle); }

        [StructLayout(LayoutKind.Sequential)]
        private struct FileInformation {
            public uint Attributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
            public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
        }
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInformation info);

        public static string FileId(FileStream stream) {
            FileInformation info;
            if (!GetFileInformationByHandle(stream.SafeFileHandle, out info))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            if (info.Links != 1) throw new IOException("AMBIGUOUS_WORKSPACE_LINKS");
            return string.Format("{0:x8}:{1:x8}{2:x8}", info.Volume, info.IndexHigh, info.IndexLow);
        }
    }
}
