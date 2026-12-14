# Holiday Release LinkedIn photo generator

A one-page tool for the PeoplesHR v10.4 Holiday Release. Guests upload the photo taken of them at the green screen, see themselves on the event background, download it, then copy a LinkedIn caption.

Everything runs in the guest's browser. Photos are not uploaded or stored anywhere.

## How it works

1. **Upload.** JPG, PNG or HEIC (iPhone). HEIC is converted on the device when the browser can't open it.
2. **Adjust.** The green screen is removed and the person is placed on the template. If no green is found, an on-device AI cut-out is used instead. Guests can drag, resize and fine-tune the green cleanup. They must download (or share) the photo before they can continue.
3. **Share.** Guests pick a caption, preview it as a LinkedIn post with their photo, and copy it.

Only the background is removed: the person's pixels are never redrawn.

## Hosting

It is a static site: upload the whole folder to any web host. Serve it over `https`, or copying the caption and the phone share button will not work.

To try it locally:

```
python3 -m http.server 8080
```

then open http://localhost:8080/.

## Changing it for an event

Edit `js/config.js`:

- `background`: the template image (the finished photo uses its size, scaled up to at least 1080 px wide).
- `foreground`: parts of the template kept in front of the person (badge and text), in template pixels.
- `bottomFade`: the blue fade behind the badge and text.
- `edgeFeather`: softness of the person's edges, 0 to 1.
- `personHeight`, `personX`: default size and position of the person.
- `eventName`, `hashtags`, `captions`: the LinkedIn captions.

## Third-party code

- `js/vendor/heic-to.js`: [heic-to](https://github.com/hoppergee/heic-to), LGPL-3.0 (licence alongside). Loaded only for HEIC photos the browser can't open.
- `js/vendor/mediapipe/`: [MediaPipe Tasks Vision](https://github.com/google-ai-edge/mediapipe) and the selfie multiclass segmentation model, Apache-2.0 (licence and notice alongside). Loaded only for photos without a green screen.
