// What happens after the child picks a letter. The parent chooses one sequence
// in the parent menu (settings.sequence). Every sequence starts on the story
// screen with the letter's drawing while its name is said.
//
// Steps:
//   name     – drawing + the letter's name, then 1 s
//   drawing  – the drawing's own recording, if there is one, then 1 s
//   story    – the story with the photos
//   say      – "Say it" (always included)
//   sayOpt   – "Say it" only when the "Say it" setting is on (used by the full sequence only)
//   find     – "Find it"
//   find2    – a second "Find it" for the same letter, with different other letters
//   trace    – the child traces the letter with a finger
//   dots     – the child decorates the letter with coloured dots, one per touch
export const SEQUENCES = [
  { id: 'full', label: 'רצף מלא', desc: 'ציור ושם, סיפור, "תגיד בקול" (לפי ההגדרה למטה), "מצא את האות"',
    steps: ['name', 'drawing', 'story', 'sayOpt', 'find'] },
  { id: 'story', label: 'סיפור בלבד', desc: 'ציור ושם, ואז הסיפור. בלי שאלות',
    steps: ['name', 'drawing', 'story'] },
  { id: 'meet', label: 'הכרות', desc: 'רק הציור עם שם האות (והקלטת הציור, אם יש). קצר מאוד',
    steps: ['name', 'drawing'] },
  { id: 'find', label: 'משחק מציאה', desc: 'ציור ושם, ואז מיד "מצא את האות"',
    steps: ['name', 'find'] },
  { id: 'practice', label: 'תרגול', desc: 'ציור ושם, "תגיד בקול", "מצא את האות". בלי סיפור',
    steps: ['name', 'say', 'find'] },
  { id: 'double', label: 'מציאה כפולה', desc: 'הרצף המלא, ואחריו עוד "מצא את האות" עם אותיות אחרות לצידה',
    steps: ['name', 'drawing', 'story', 'say', 'find', 'find2'] },
  { id: 'trace', label: 'רצף עם עקיבה', desc: 'הרצף המלא, ובסופו הילד מצייר את האות באצבע',
    steps: ['name', 'drawing', 'story', 'say', 'find', 'trace'] },
  { id: 'dots', label: 'רצף עם נקודות', desc: 'הרצף המלא, ובסופו הילד מקשט את האות בנקודות צבעוניות, נגיעה אחת לכל נקודה',
    steps: ['name', 'drawing', 'story', 'say', 'find', 'dots'] },
];

export const SEQ_BY_ID = Object.fromEntries(SEQUENCES.map(q => [q.id, q]));
export const getSequence = id => SEQ_BY_ID[id] || SEQ_BY_ID.full;
