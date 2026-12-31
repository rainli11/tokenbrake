using System;
using System.IO;
using System.Diagnostics;
using System.Drawing;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using System.Net;
using System.Threading.Tasks;

class Launcher : Form {
    static readonly string AppDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "app");
    static readonly string Node = Path.Combine(AppDir,"node.exe");
    static readonly string Script = Path.Combine(AppDir,"cli.cjs");
    Process child;
    string url;
    Label info, status;
    Button demo, project, reopen, stop, overview;
    ComboBox source;

    static Process StartConsole(string args) {
        if (!File.Exists(Node) || !File.Exists(Script))
            throw new Exception("请完整解压 ZIP，保留 app 目录。 Extract the entire ZIP.");
        var start = new ProcessStartInfo(Node, "\""+Script+"\" ui "+args+" --json");
        start.WorkingDirectory=AppDir;
        start.UseShellExecute=false;
        start.CreateNoWindow=true;
        start.RedirectStandardInput=true;
        start.RedirectStandardOutput=true;
        start.RedirectStandardError=true;
        start.StandardOutputEncoding=Encoding.UTF8;
        start.StandardErrorEncoding=Encoding.UTF8;
        start.EnvironmentVariables["TOKENBRAKE_LAUNCHER"]="1";
        var process=Process.Start(start);
        process.ErrorDataReceived+=delegate {};
        process.BeginErrorReadLine();
        return process;
    }

    static string Address(string line) {
        var m=Regex.Match(line??"",@"http://127\.0\.0\.1:[0-9]{1,5}/#[0-9a-f]{64}");
        if(!m.Success) throw new Exception("启动失败。 "+(line??"Check app folder and Node runtime."));
        return m.Value;
    }

    static int Check() {
        using (var proc=StartConsole("--demo")) {
            try {
                var line=proc.StandardOutput.ReadLineAsync();
                if(!line.Wait(15000))return 2;
                var uri=new Uri(Address(line.Result));
                using(var client=new WebClient()){
                    client.Proxy=null;
                    if(!client.DownloadString(uri.GetLeftPart(UriPartial.Authority)).Contains("TokenBrake"))return 3;
                }
            } finally {proc.StandardInput.Close();}
            return proc.WaitForExit(6000)?proc.ExitCode:4;
        }
    }

    Button AddButton(string caption,int x,int y,int width,EventHandler click) {
        Button b=new Button{Text=caption,Left=x,Top=y,Width=width,Height=42,FlatStyle=FlatStyle.Flat,BackColor=Color.White};
        b.FlatAppearance.BorderColor=Color.LightGray;
        b.Click+=click;
        Controls.Add(b);
        return b;
    }

    void ShowBrowser() {
        try { Process.Start(new ProcessStartInfo(url){UseShellExecute=true}); }
        catch { MessageBox.Show("请在本机浏览器打开以下私密链接，勿分享。\n"+url); }
    }

    void Shutdown() {
        if(child!=null) {
            try {child.StandardInput.Close();}catch(IOException){} catch(InvalidOperationException){}
            child.Dispose();
            child=null;
        }
        SetStatus("未连接",Color.SlateGray);
        reopen.Enabled=stop.Enabled=false;
        overview.Enabled=project.Enabled=demo.Enabled=source.Enabled=true;
        info.Text="已断开管理台。已安装的项目 Hook 仍然保留。";
    }

    void SetStatus(string label, Color color) {
        status.Text=label;
        status.ForeColor=color;
    }

    async void Run(string args) {
        Process active=null;
        try {
            overview.Enabled=project.Enabled=demo.Enabled=source.Enabled=false;
            info.Text="正在启动本机管理台…";
            child=StartConsole(args);
            active=child;
            stop.Enabled=true;
            SetStatus("正在启动",Color.DarkGoldenrod);
            var read=active.StandardOutput.ReadLineAsync();
            var completed=await Task.WhenAny(read,Task.Delay(15000));
            if(active!=child || IsDisposed)return;
            if(completed!=read)throw new TimeoutException("等待管理台超过 15 秒。请检查 app 目录是否完整，然后重试。");
            var line=await read;
            url=Address(line);
            SetStatus(args=="--demo"?"演示运行中":args=="--overview"?"用量概览":"项目运行中",Color.FromArgb(8,120,105));
            reopen.Enabled=stop.Enabled=true;
            info.Text="管理台已启动。关闭此窗口即可停止服务。请勿转发浏览器链接。";
            ShowBrowser();
        } catch(Exception e) {
            if(IsDisposed || active!=child)return;
            Shutdown();
            SetStatus("启动失败",Color.Firebrick);
            MessageBox.Show(e.Message,"TokenBrake");
        }
    }

    Launcher() {
        Font=new Font("Microsoft YaHei UI",10);
        Text="TokenBrake  0.11  ·  Local console";
        AutoScaleMode=AutoScaleMode.Dpi;
        ClientSize=new Size(560,385);
        FormBorderStyle=FormBorderStyle.FixedDialog;
        MaximizeBox=false;
        StartPosition=FormStartPosition.CenterScreen;
        BackColor=Color.FromArgb(245,248,250);
        ForeColor=Color.FromArgb(23,46,65);
        Controls.Add(new Label{Text="TokenBrake",Font=new Font("Segoe UI",23,FontStyle.Bold),Left=26,Top=18,Width=300,Height=49});
        status=new Label{Left=330,Top=23,Width=199,Height=36,TextAlign=ContentAlignment.MiddleRight,
                         Font=new Font("Microsoft YaHei UI",10,FontStyle.Bold)};
        Controls.Add(status);
        Controls.Add(new Label{Text="自动打开近 30 天用量。切换模式请先停止服务。项目设置仅在确认后更改。",Left=30,Top=78,Width=500,Height=52});
        overview=AddButton("用量 / Usage",30,135,156,delegate{Run("--overview");});
        demo=AddButton("演示 / Demo",199,135,156,delegate{Run("--demo");});
        overview.BackColor=Color.FromArgb(8,120,105);overview.ForeColor=Color.White;
        project=AddButton("项目 / Project",368,135,161,delegate{
            using(var dialog=new FolderBrowserDialog()){
                dialog.Description="选择要管理 Hook 的项目根目录";
                dialog.ShowNewFolderButton=false;
                if(dialog.ShowDialog()!=DialogResult.OK)return;
                string path=Path.GetFullPath(dialog.SelectedPath).Replace('\\','/');
                Run("--project \""+path+"\""+(source.SelectedIndex==1?" --desktop":""));
            }
        });
        Controls.Add(new Label{Text="项目模式日志来源",Left=30,Top=201,Width=160,Height=30});
        source=new ComboBox{Top=198,Left=190,Width=339,DropDownStyle=ComboBoxStyle.DropDownList};
        source.Items.AddRange(new string[]{"自动发现（优先 Claude Code）","Claude Desktop"});
        source.SelectedIndex=0;
        Controls.Add(source);
        info=new Label{Text="全程本机处理。安装 Hook 后请保留程序目录，移动前先卸载。",Left=30,Top=245,Width=495,Height=54};
        Controls.Add(info);
        reopen=AddButton("重新打开  /  Open",30,315,239,delegate{ShowBrowser();});
        stop=AddButton("停止服务  /  Stop",285,315,244,delegate{Shutdown();});
        SetStatus("未连接",Color.SlateGray);
        reopen.Enabled=stop.Enabled=false;
        var timer=new Timer{Interval=2000};
        timer.Tick+=delegate{if(child!=null&&reopen.Enabled&&child.HasExited)Shutdown();};
        timer.Start();
        Shown+=delegate{Run("--overview");};
        FormClosing+=delegate{timer.Stop();Shutdown();};
    }
    [STAThread]
    static int Main(string[] args) {
        if(args.Length==1 && args[0]=="--self-test") {
            try{return Check();}catch(Exception e){Console.Error.WriteLine(e.Message);return 1;}
        }
        Application.EnableVisualStyles();
        Application.Run(new Launcher());
        return 0;
    }
}
