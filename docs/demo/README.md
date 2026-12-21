# Recording the demo

The README opens with a short demo of Hover doing one real task. This is how to record it so it stays honest and small.

## What makes a good demo

- **One real task, start to finish**, with a real model. No stand-in model, no staged results.
- **10 to 20 seconds.** If the task takes longer, speed up the waiting parts and say so on screen ("2x").
- **Show one approval card**, then "Allow all in this chat", so viewers see that Hover asks first.
- **Nothing private on screen**: use a test account, sample data and a clean desktop. Close notifications.
- **Say which model ran it** in the caption or the alt text.

## Recording

- **Windows:** [ScreenToGif](https://www.screentogif.com/) records a region and exports GIF or MP4.
- **macOS:** the Screenshot app (`Shift+Cmd+5`) records MP4; convert with `ffmpeg` or [gifski](https://gif.ski/).
- **Linux:** [Peek](https://github.com/phw/peek) or `ffmpeg -f x11grab`.

Record a 1280×720 region at 15 frames per second.

## Export

- `docs/demo.gif`: keep it under about 8 MB so the README loads quickly. With ffmpeg and gifski:

  ```bash
  ffmpeg -i demo.mp4 -vf "fps=15,scale=960:-1" frames/%04d.png
  gifski --fps 15 --width 960 -o docs/demo.gif frames/*.png
  ```

- Keep the MP4 as well: launch sites such as Product Hunt and Reddit play video better than GIFs.

Then replace the image at the top of the README with `docs/demo.gif`, as the comment there describes.
