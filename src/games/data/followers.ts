/**
 * Instagram followers in millions, for /followers. Public counts, rounded.
 * Sources: Wikipedia's "List of most-followed Instagram accounts" (November 2026) and
 * HypeAuditor's top Instagram accounts (December 2026). Update FOLLOWERS_AS_OF with the numbers.
 */
export const FOLLOWERS_AS_OF = 'late 2026';

export interface Celebrity {
  name: string;
  /** What they're known for. */
  about: string;
  /** Millions of followers. */
  millions: number;
}

const c = (name: string, about: string, millions: number): Celebrity => ({ name, about, millions });

export const CELEBRITIES: readonly Celebrity[] = [
  c('Cristiano Ronaldo', 'footballer', 681),
  c('Lionel Messi', 'footballer', 515),
  c('Selena Gomez', 'singer and actor', 399),
  c('Dwayne Johnson', 'actor, "The Rock"', 380),
  c('Kylie Jenner', 'reality TV and make-up', 378),
  c('Ariana Grande', 'singer and actor', 360),
  c('Kim Kardashian', 'reality TV and fashion', 343),
  c('Beyoncé', 'singer', 298),
  c('Khloé Kardashian', 'reality TV', 291),
  c('Justin Bieber', 'singer', 285),
  c('Kendall Jenner', 'model', 277),
  c('Taylor Swift', 'singer', 272),
  c('Virat Kohli', 'cricketer', 271),
  c('Neymar', 'footballer', 241),
  c('Jennifer Lopez', 'singer and actor', 239),
  c('Kourtney Kardashian', 'reality TV', 208),
  c('Miley Cyrus', 'singer', 205),
  c('Katy Perry', 'singer', 195),
  c('Zendaya', 'actor', 178),
  c('Kevin Hart', 'comedian and actor', 171),
  c('Cardi B', 'rapper', 160),
  c('LeBron James', 'basketball player', 153),
  c('Demi Lovato', 'singer', 147),
  c('Rihanna', 'singer and make-up', 145),
  c('Drake', 'rapper', 139),
  c('Chris Brown', 'singer', 139),
  c('Kylian Mbappé', 'footballer', 137),
  c('Ellen DeGeneres', 'TV host', 129),
  c('Billie Eilish', 'singer', 123),
  c('Narendra Modi', 'prime minister of India', 106),
  c('Lisa', 'BLACKPINK singer', 105),
  c('Vin Diesel', 'actor', 103),
  c('Shakira', 'singer', 103),
  c('Gal Gadot', 'actor', 103),
  c('Shraddha Kapoor', 'actor', 93),
  c('Priyanka Chopra', 'actor', 92),
  c('MrBeast', 'YouTuber', 91),
  c('Jennie', 'BLACKPINK singer', 89),
  c('Dua Lipa', 'singer', 89),
  c('David Beckham', 'former footballer', 88),
  c('Snoop Dogg', 'rapper', 87),
  c('Alia Bhatt', 'actor', 85),
  c('Rosé', 'BLACKPINK singer', 83),
  c('Jisoo', 'BLACKPINK singer', 80),
  c('V', 'BTS singer', 78),
  c('The Weeknd', 'singer', 77),
  c('Salman Khan', 'actor', 73),
  c('Karol G', 'singer', 71),
  c('Tom Holland', 'actor', 68),
  c('Mohamed Salah', 'footballer', 68),
  c('Jimin', 'BTS singer', 61),
  c('Robert Downey Jr.', 'actor', 61),
  c('Lamine Yamal', 'footballer', 59),
  c('Hailey Bieber', 'model', 59),
  c('Travis Scott', 'rapper', 58),
  c('J-Hope', 'BTS rapper', 58),
  c('Jin', 'BTS singer', 57),
  c('Virginia Fonseca', 'influencer', 57),
  c('IShowSpeed', 'streamer', 57),
  c('Suga', 'BTS rapper', 56),
  c('RM', 'BTS rapper', 54),
  c('Sabrina Carpenter', 'singer', 51),
  c('Olivia Rodrigo', 'singer', 43),
  c('Hyunjin', 'Stray Kids rapper', 35),
  c('Jungkook', 'BTS singer', 28),
  c('Noah Schnapp', 'actor', 25),
  c('Song Kang', 'actor', 23),
];
