import type { PostingInput } from '../search';

/*
 * SYNTHETIC postings, written by hand for tests. None is a real vacancy,
 * no employer is named, and nothing here was read from any site.
 */
export const SYNTHETIC_POSTINGS: readonly PostingInput[] = [
  { id: 's-vp-product', title: 'VP Product', description: 'Lead the product organisation of a B2B platform. 10+ years of product management experience.' },
  { id: 's-pm-he', title: 'מנהל/ת מוצר בכיר/ה', description: 'ניסיון של 5 שנים בניהול מוצר. תואר ראשון - יתרון.' },
  { id: 's-sw-eng', title: 'Senior Backend Engineer', description: 'Node.js and TypeScript. 5+ years of experience. Full-time, hybrid.' },
  { id: 's-rn-he', title: 'דרוש/ה אח/ות מוסמך/ת למחלקה פנימית', description: 'רישיון משרד הבריאות - חובה. עבודה במשמרות כולל משמרות לילה וסופ"ש. משרה מלאה.' },
  { id: 's-rn-en', title: 'Registered Nurse (RN) - Emergency Department', description: 'Valid nursing license required. Rotating shifts, including night shifts. Full-time.' },
  { id: 's-caregiver', title: 'מטפלת סיעודית לקשיש', description: 'משרה חלקית, ללא ניסיון, הכשרה תינתן. שליטה בעברית ברמה בסיסית.' },
  { id: 's-truck-he', title: 'נהג/ת משאית C לחלוקה באזור המרכז', description: 'רישיון נהיגה C חובה. ניסיון של שנתיים לפחות - 2 שנות ניסיון. משרה מלאה, יציאה מוקדמת.' },
  { id: 's-truck-en', title: 'Truck Driver - Regional Routes', description: 'CDL required. Full-time. 1 year of driving experience.' },
  { id: 's-cashier-he', title: 'קופאי/ת לסניף רשת', description: 'משרה חלקית או מלאה, משמרות בוקר וערב. ללא ניסיון, אנחנו מכשירים. מתאים לסטודנטים.' },
  { id: 's-cashier-en', title: 'Cashier', description: 'Part-time, weekend shifts available. No experience required, we will train.' },
  { id: 's-teacher-he', title: 'מורה לבית ספר יסודי - כיתה ג', description: 'תעודת הוראה - חובה. תואר ראשון בחינוך - חובה. משרה מלאה.' },
  { id: 's-teacher-en', title: 'Elementary School Teacher, Grade 2', description: 'Teaching license required. Bachelor\'s degree required. Full-time.' },
  { id: 's-assistant-kg', title: 'סייעת לגן ילדים', description: 'חצי משרה, בשעות הבוקר. ללא ניסיון.' },
  { id: 's-accountant', title: 'רו"ח לפירמה בתל אביב', description: 'רו"ח מוסמך. ניסיון של 3 שנים בביקורת. משרה מלאה.' },
  { id: 's-bookkeeper', title: 'מנהל/ת חשבונות סוג 3', description: 'ניסיון של שנתיים לפחות - 2 שנות ניסיון בהנהלת חשבונות. משרה מלאה.' },
  { id: 's-elec-tech', title: 'Electrical Technician', description: 'Maintain control panels in a plant. 3+ years of experience. Shift work.' },
  { id: 's-electrician-he', title: 'חשמלאי/ת מוסמך/ת לחברת אחזקה', description: 'רישיון חשמלאי מוסמך - חובה. משרה מלאה.' },
  { id: 's-warehouse-he', title: 'עובדי מחסן ומלקטים למרלו"ג', description: 'עבודה במשמרות, ללא ניסיון. משרה מלאה. אפשרות למשמרות לילה.' },
  { id: 's-warehouse-en', title: 'Warehouse Associate', description: 'Entry-level. Day shifts. Part-time and full-time available.' },
  { id: 's-forklift', title: 'מלגזן/ית', description: 'רישיון מלגזה בתוקף - חובה. משרה מלאה.' },
  { id: 's-csr-he', title: 'נציג/ת שירות לקוחות למוקד', description: 'משרה חלקית מתאימה לסטודנטים. ללא ניסיון. שליטה מלאה בעברית.' },
  { id: 's-admin-he', title: 'מזכירה / עוזרת מנהלית למשרד עורכי דין', description: 'ניסיון של שנה לפחות - 1 שנות ניסיון. שליטה באופיס. משרה מלאה.' },
  { id: 's-admin-en', title: 'Administrative Assistant', description: 'Support a small office team. No degree required. Full-time. Fluent English and Hebrew.' },
  { id: 's-public-he', title: 'רכז/ת עירוני/ת לקידום נוער בעירייה', description: 'מכרז פנימי-חיצוני. תואר אקדמי - חובה. משרה מלאה.' },
  { id: 's-social-worker', title: 'עובד/ת סוציאלי/ת למחלקת רווחה', description: 'תואר ראשון בעבודה סוציאלית - חובה. רישום בפנקס העובדים הסוציאליים.' },
  { id: 's-waiter', title: 'מלצרים ומלצריות למסעדה', description: 'ללא ניסיון, משמרות ערב וסופ"ש. מתאים לסטודנטים, משרה חלקית.' },
  { id: 's-hotel', title: 'פקיד/ת קבלה במלון', description: 'עבודה במשמרות כולל לילות. אנגלית ברמה גבוהה. משרה מלאה.' },
  { id: 's-housekeeper', title: 'Room Attendant', description: 'Hotel housekeeping. No experience necessary. Full-time.' },
  { id: 's-production', title: 'עובדי ייצור למפעל בצפון', description: 'עבודה במשמרות, ללא צורך בניסיון. משרה מלאה, הסעות.' },
  { id: 's-multi', title: 'נהג/ת ומחסנאי/ת', description: 'דרושים לחברה: מגוון משרות.' },
  { id: 's-vague', title: 'דרושים עובדים', description: 'פרטים בטלפון.' },
];
