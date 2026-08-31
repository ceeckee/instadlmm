property siteURL : "http://127.0.0.1:7580/"

on launchAndOpen()
  try
    set launcherPath to POSIX path of (path to resource "launch-macos.sh")
    do shell script "/bin/zsh " & quoted form of launcherPath
    open location siteURL
  on error errorMessage
    display notification errorMessage with title "InstaDLMM could not start"
  end try
end launchAndOpen

on run
  launchAndOpen()
end run

on reopen
  launchAndOpen()
end reopen

on idle
  return 3600
end idle
