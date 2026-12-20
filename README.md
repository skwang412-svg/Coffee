# Shot Coach

An espresso shot coach that runs in the phone's browser. Point the camera at the machine's shot timer and the scale, draw a box over each display once, and it:

- starts tracking by itself when the timer starts or the weight rises
- reads both seven-segment displays live, filtering out misreads
- moves a sour, sweet, bitter gauge as the shot runs
- picks each shot's stop point from that shot's own flow (slow shots stop lighter, fast shots heavier)
- beeps, vibrates and says "Stop" just before the stop point
- waits for the last drips, grabs the final weight, and asks for one tap on how it tasted
- learns from each rating where the sweet spot is for those beans

Everything stays on the phone (browser storage). Install it from Chrome's menu with "Add to Home screen".
