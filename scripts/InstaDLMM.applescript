on run
  try
    do shell script "/bin/zsh " & quoted form of "/Users/petriky/Documents/instadlmm/scripts/launch-macos.sh"
    open location "http://127.0.0.1:7580/"
  on error errorMessage
    display dialog "InstaDLMM could not start." & return & return & errorMessage buttons {"OK"} default button "OK" with icon stop
  end try
end run
