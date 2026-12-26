using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Text;

// This GUI-subsystem helper uses only the caller's redirected standard streams.
internal static class CaptainWindowsFilesystem
{
    private const uint FileObject = 1;
    private const uint OwnerGroupAndDacl = 0x1 | 0x2 | 0x4;
    private const uint DirectoryAttribute = 0x10;
    private const uint InvalidAttributes = 0xffffffff;

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern uint GetNamedSecurityInfoW(string path, uint objectType, uint securityInfo,
        out IntPtr owner, out IntPtr group, out IntPtr dacl, IntPtr sacl, out IntPtr descriptor);

    [DllImport("advapi32.dll", ExactSpelling = true)]
    private static extern uint GetSecurityDescriptorLength(IntPtr descriptor);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern uint GetFileAttributesW(string path);

    [DllImport("kernel32.dll", ExactSpelling = true)]
    private static extern IntPtr LocalFree(IntPtr memory);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool MoveFileW(string source, string destination);

    private static string ReadAcl(string path)
    {
        uint attributes = GetFileAttributesW(path);
        if (attributes == InvalidAttributes) throw new Win32Exception(Marshal.GetLastWin32Error());
        IntPtr owner, group, dacl, descriptor;
        uint status = GetNamedSecurityInfoW(path, FileObject, OwnerGroupAndDacl,
            out owner, out group, out dacl, IntPtr.Zero, out descriptor);
        if (status != 0) throw new Win32Exception((int)status);
        try
        {
            var bytes = new byte[checked((int)GetSecurityDescriptorLength(descriptor))];
            Marshal.Copy(descriptor, bytes, 0, bytes.Length);
            // Get-Acl uses the same .NET representation, which canonicalizes explicit ACEs.
            // Signed plans compare the resulting SDDL byte for byte.
            var security = new CommonSecurityDescriptor((attributes & DirectoryAttribute) != 0, false, bytes, 0);
            return security.GetSddlForm(AccessControlSections.All);
        }
        finally { LocalFree(descriptor); }
    }

    private static int Main(string[] args)
    {
        try
        {
            if (args.Length == 2 && args[0] == "read-acl")
            {
                using (var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)))
                    output.Write(ReadAcl(args[1]));
                return 0;
            }
            if (args.Length == 3 && args[0] == "move-directory")
            {
                if (!MoveFileW(args[1], args[2])) throw new Win32Exception(Marshal.GetLastWin32Error());
                return 0;
            }
            throw new ArgumentException("Expected read-acl with one path or move-directory with two paths.");
        }
        catch (Win32Exception error)
        {
            Console.Error.WriteLine("Windows filesystem operation refused: " + error.NativeErrorCode + " " + error.Message);
            return 1;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }
}
