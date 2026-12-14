/*
 * Everything you are likely to change for an event lives in this file.
 */
window.BOOTH_CONFIG = {
  // Event background template. The finished photo uses this image's size,
  // so a 1080 x 1350 template gives a 1080 x 1350 photo (good for LinkedIn).
  background: 'assets/background.png',

  // Optional PNG with transparency drawn ON TOP of the person (logos, frame,
  // event name strip). Leave as null if the template has no foreground layer.
  overlay: null, // e.g. 'assets/overlay.png'

  // Parts of the background to keep in FRONT of the person, cut out of the
  // background itself. Measured in background pixels (template is 1120 x 1405).
  //   copy:  a solid piece, with rounded corners (the v10.4 badge)
  //   light: white text on the blue, background removed ("Join the Magic")
  // Not needed if you supply an overlay PNG above.
  foreground: [
    { type: 'copy', x: 288, y: 1026, w: 274, h: 268, radius: 46 },
    { type: 'light', x: 588, y: 1076, w: 262, h: 178 }
  ],

  // Blue fade over the bottom of the person, behind the badge and text, so they
  // stand out. start: where the fade begins (fraction of the height from the
  // top); opacity: how strong it is at the very bottom (0 to 1).
  bottomFade: { start: 0.58, opacity: 0.97 },

  // Softness of the person's edges, 0 (hard) to 1 (very soft). Feathers the
  // outline and fades out the body where the original photo's frame cut it
  // off (sides and top).
  edgeFeather: 0.3,

  // Where the person sits on the template, as fractions of the template.
  personHeight: 0.80, // height of the person (top of head to bottom of photo)
  personX: 0.5,       // horizontal centre of the person (0 = left, 1 = right)

  // Caption options in the Share step. label = the tone, shown on its button.
  // Each caption carries its own hashtags.
  captions: [
    {
      label: 'Festive & inviting',
      text: 'A new version, a little more magic and a whole lot of excitement! ❄️✨\n\n' +
        'The PeoplesHR v10.4 Holiday Release is here, bringing enhanced Lexi AI capabilities, a redesigned Performance Evaluation experience and smarter ways to manage your workforce.\n\n' +
        'This season, there\'s more to unwrap than just gifts.\n\n' +
        'Join the magic with PeoplesHR v10.4!\n\n' +
        '#PeoplesHR #JoinTheMagic #HolidayRelease #Version104 #HRTech'
    },
    {
      label: 'Personal & team-centric',
      text: 'Behind every bit of magic is a team that makes it happen. And I\'m excited to be part of ours! ✨\n\n' +
        'With the PeoplesHR v10.4 Holiday Release, we\'re bringing smarter workforce management, enhanced AI capabilities and better employee experiences to organisations around the world.\n\n' +
        'Here\'s to empowering the people who make extraordinary things happen.\n\n' +
        'Ready for an upgrade? Join the magic!\n\n' +
        '#PeoplesHR #JoinTheMagic #HolidayRelease #Version104 #LifeAtPeoplesHR'
    },
    {
      label: 'Playful & product-focused',
      text: 'Officially in holiday mode and ready for v10.4! ☃️\n\n' +
        'From managing complex shifts and tracking performance throughout the year to doing more with Lexi AI, our latest release brings a little extra magic to everyday workforce management.\n\n' +
        'New capabilities. New possibilities. Same passion for empowering people.\n\n' +
        'Come join the magic with PeoplesHR v10.4!\n\n' +
        '#PeoplesHR #JoinTheMagic #HolidayRelease #Version104 #HRTech'
    }
  ],

  // Name of the downloaded file.
  fileName: 'peopleshr-event-photo.jpg'
};
