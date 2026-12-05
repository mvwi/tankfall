# Renders the intro: a session collapses into mountains, the tanks drop, the color wave, one shot.
# Run from the repo root: vhs media/collapse.tape (needs vhs and ttyd)

Output media/collapse.gif
Output media/collapse.mp4

Set Shell "bash"
Set FontSize 12
Set Width 692
Set Height 1156
Set Padding 10
Set Theme "Catppuccin Mocha"
Set Framerate 30

Hide
Type "clear && node cli.ts --screen media/showcase.txt --bot --mute"
Enter
Sleep 300ms
Show

# the slide, the barrage, the collapse, the tanks, the color wave, ROUND 1, FIRE!
Sleep 10s

# one shot and the bot's answer
Up
Up
Up
Up
Up
Enter
Sleep 6s
