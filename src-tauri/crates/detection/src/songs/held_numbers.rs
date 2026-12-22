//! What the next fragment does to a hymn number still held: finish it, fix it or refuse it.

use std::time::Instant;

use super::counts::{counted, counts_something};
use super::digits::digits_go_on;
use super::hymn_word::{misheard_before, misheard_hymnal, CALL_WORDS};
use super::number_fixes::{
    correction_number, fixed_number, fixed_query, not_this_one_then, number_after_fix,
    only_a_correction, refusal_of, retracts, Refusal,
};
use super::numbers::{
    hymn_number_at, hymn_value, open_number, opens_with_bare_number, read_pending_number,
    tens_after, with_and_tens,
};
use super::pending::{
    card, held_card, into_card, open_and, releases_by_time, said, PendingHymn, PendingKind,
    PENDING_HYMN_TTL, PUT_OFF,
};
use super::take_backs::{opens_with_take_back, refuses};
use super::words::{opens_with_reference, snippet_window, word_char};
use super::{SongQuery, SongSpotter};
use crate::direct::past_talk::points_back;
use crate::direct::parser::{
    addressing, after_hold, among as is_any, clause_words, ends_on, ends_on_correction, negated,
    negates_after, opens_with_connector, puts_off, tokenize, trails_off, unfinished, with_carry,
    Held, Kind, PutOff, Token, HOLD_LATE, HOLD_WINDOW,
};

impl SongSpotter {
    /// An open number that nothing went on with in time was whole, but late: a card.
    /// The last of the tuple is whether a quiet room would have released it as it was.
    pub(super) fn take_late_number(&mut self, now: Instant) -> Option<(i32, String, bool)> {
        let PendingHymn {
            kind: PendingKind::Open(number) | PendingKind::Fixing(number),
            armed_at,
            ..
        } = self.pending.as_ref().filter(|state| !open_and(state))?
        else {
            return None;
        };
        let number = *number;
        if !(HOLD_WINDOW..HOLD_LATE).contains(&now.duration_since(*armed_at)) {
            return None;
        }
        self.pending.take().map(|state| {
            // Only a round hundred said in digits is whole: "four hundred and" went on by its
            // own words, and the "#" in the carry says the digits were written.
            let quiet =
                state.lead.is_empty() && state.carry.starts_with('#') && releases_by_time(&state);
            (number, state.snippet, quiet)
        })
    }

    /// "hymn 245" then "sorry, 254": the number just sent was wrong, and so
    /// was one still held open.
    pub(super) fn corrected_number(&mut self, text: &str, now: Instant) -> Option<Vec<SongQuery>> {
        let fresh = |at: Instant| now.duration_since(at) < PENDING_HYMN_TTL;
        let waiting = self.correcting_at.take().is_some_and(fresh);
        let fixing = matches!(
            self.pending,
            Some(PendingHymn {
                kind: PendingKind::Fixing(_),
                ..
            })
        );
        let recent = self.last_number.filter(|&(at, ..)| fresh(at));
        let was_card = recent.is_some_and(|(.., queued)| !queued);
        let recent = recent.map(|(_, number, _)| number);
        let open = match self.pending {
            Some(PendingHymn {
                kind:
                    PendingKind::Open(number) | PendingKind::Fixing(number) | PendingKind::Held(number),
                ..
            }) => Some(number),
            _ => None,
        };
        if !(recent.is_some() || open.is_some() || waiting) {
            return None;
        }
        let tokens = tokenize(text);
        let number = if waiting {
            number_after_fix(&tokens, text)
        } else {
            correction_number(text)
        };
        // "hymn 45," then "not 45": the call is refused, so it is never sent. The number said in
        // its place is read, and without one nothing goes out and the hold is gone.
        let number = match refusal_of(&tokens, text, open.or(recent), waiting) {
            Refusal::Instead(right) => Some(right),
            Refusal::Alone => {
                // A call said again after it was refused is a fresh one, no fix of the first.
                self.pending = None;
                self.last_number = None;
                return Some(Vec::new());
            }
            Refusal::No => number,
        };
        let Some(number) = number else {
            // "hymn 245" then "sorry" then "254".
            if only_a_correction(&tokens, waiting || fixing) {
                // "not yet" puts the call off with no fix to wait for: it said again is a fresh one.
                let wait = puts_off(&tokens) == Some(PutOff::Wait)
                    && !tokens
                        .iter()
                        .any(|token| token.is_any(&["no", "nope", "sorry"]));
                self.correcting_at = (!wait).then_some(now);
                if wait {
                    (self.pending, self.last_number) = (None, None);
                    return Some(Vec::new());
                }
                // "Hymn 12," / "not that one," / "let me find it": the held call is read with
                // the words said in between.
                let held = self.pending.as_mut();
                if let Some(held) = held {
                    match held.kind {
                        PendingKind::Held(_) => held.carry = format!("{} {text}", held.carry),
                        // "Hymn 100" / "no": the call is refused, so a quiet room never queues it.
                        PendingKind::Open(_) => PUT_OFF.clone_into(&mut held.lead),
                        _ => {}
                    }
                }
                return Some(Vec::new());
            }
            return None;
        };
        // A held hymn is a card only for its comma, unless the words before it refused it.
        let refused_hold = matches!(&self.pending, Some(PendingHymn {
            kind: PendingKind::Held(_), snippet, ..
        }) if negated(snippet));
        self.pending = None;
        let was = open.or(recent);
        let fixed = fixed_query(number, was, text, snippet_window(text));
        // A fix to a card (a call that was negated, past or joined) is no call.
        let card = was_card && (open.is_none() || refused_hold);
        Some(vec![if card { into_card(fixed) } else { fixed }])
    }

    /// "Hymn 72, not this one, 7" in one breath reads as "Hymn 72," / "not this one, 7" does.
    pub(super) fn taken_back_in_one_breath(
        &mut self,
        text: &str,
        now: Instant,
    ) -> Option<Vec<SongQuery>> {
        if !text
            .as_bytes()
            .windows(4)
            .any(|run| run.eq_ignore_ascii_case(b" one"))
        {
            return None;
        }
        let tokens = tokenize(text);
        let at = (1..tokens.len()).find(|&at| tokens[at].is_word("not"))?;
        if tokens[at - 1].kind != Kind::Comma {
            return None;
        }
        // The number before the comma must follow a hymn word: "page 45, not".
        let first = (0..at - 1)
            .rev()
            .take_while(|&i| tokens[i].is_number())
            .last()?;
        let word = first.checked_sub(1)?;
        // "number" is a hymn word only after one or after "sing": not "page number 45".
        let named = tokens[word].is_any(&["hymn", "hymns", "hymnal", "song"])
            || tokens[word].is_word("number")
                && word > 0
                && tokens[word - 1].is_any(&["hymn", "hymnal", "song", "sing"]);
        if !named {
            return None;
        }
        self.take_back(&tokens[at..], text, now)
    }

    /// The fragment after a number that nothing went on with in time: the number goes out as a
    /// card, then whatever `text` says on its own.
    pub(super) fn after_late_number(&mut self, text: &str, now: Instant) -> Option<Vec<SongQuery>> {
        let (number, snippet, quiet) = self.take_late_number(now)?;
        let late = snippet.clone();
        let found = self.with_number(number, snippet, text, now);
        // "Hymn number 100" then "and let us all stand" a while later: a quiet room would
        // have let 100 go as it was, and these words add no number to it.
        let tokens = tokenize(text);
        let adds =
            tens_after(number, text).is_some() || read_pending_number(&tokens, text).is_some();
        let refused = refuses("", text) || points_back("", text, false) || negates_after(text);
        if quiet && !adds && puts_off(&tokens).is_none() && !refused {
            return Some(found);
        }
        let demoted = found.into_iter().map(|query| match query {
            SongQuery::HymnNumber {
                number: said,
                snippet,
            } if said == number && snippet == late => SongQuery::HymnCard { number, snippet },
            other => other,
        });
        Some(demoted.collect())
    }

    /// "Hymn 72," then "not this one, 73" takes 72 back and names 73. A bare single digit
    /// ("not this one, 7") is too short to trust, so it is only a card.
    pub(super) fn take_back(
        &mut self,
        tokens: &[Token<'_>],
        text: &str,
        now: Instant,
    ) -> Option<Vec<SongQuery>> {
        let at = not_this_one_then(tokens)?;
        let lone = (at == 4)
            .then(|| hymn_value(tokens, at))
            .flatten()
            .filter(|&(n, _)| n < 10);
        if let Some((number, _)) = lone {
            return Some(vec![card(number, text)]);
        }
        Some(self.spot_inner(&format!("hymn {}", &text[tokens[at].start..]), now))
    }

    /// The fragment after a held hymn number: a second number with nothing
    /// joining it leaves the first a card, anything else releases it once.
    /// What followed the number is read with this fragment, and the sentence before the
    /// number in front, as one fragment would be read.
    pub(super) fn after_held(
        &mut self,
        (number, armed_at, snippet, (carry, lead)): (i32, Instant, String, (String, String)),
        text: &str,
        (now, silent): (Instant, bool),
    ) -> Vec<SongQuery> {
        if let Some(found) = digits_go_on(number, text, &snippet) {
            return found;
        }
        let tokens = tokenize(text);
        // "Hymn 300, and" then "20": the "and" that ended the held fragment opens this one.
        let linked = ends_on(&carry, "and");
        let joined = if linked {
            format!("and {text}")
        } else {
            text.to_owned()
        };
        // "Hymn 45, church" then "not today": the address keeps its comma before the refusal.
        let named = clause_words(carry.trim_start_matches([',', ' ']));
        // A name goes on ("Pastor" then "Mensah") and "no" belongs to the words after it.
        let goes_on = text.starts_with(char::is_uppercase) || named.last() == Some(&"no");
        let gap = if addressing(&named) && !carry.ends_with(',') && !goes_on {
            ","
        } else {
            ""
        };
        let carry = format!("{carry}{gap} {text}");
        // "and" or "and then" may lead to a second number. Anything else, "please stand" or
        // "amen", says what became of the hymn.
        let connector = linked || opens_with_connector(&tokens);
        let heard = tokenize(&carry);
        // "Hymn 12," then "not that one, let me find it" takes it back and names nothing.
        let start = heard
            .iter()
            .position(|t| t.kind != Kind::Comma)
            .unwrap_or(heard.len());
        let rest = &heard[start..];
        if let [not, that, one, ..] = rest {
            let plain = not.is_word("not") && that.is_any(&["that", "this"]) && one.is_word("one");
            if plain && (3..rest.len()).all(|at| hymn_value(rest, at).is_none()) {
                return Vec::new();
            }
        }
        if !silent && matches!(after_hold(&tokens, false), Held::Keep) {
            let kind = PendingKind::Held(number);
            self.pending = Some(PendingHymn {
                armed_at,
                snippet,
                kind,
                carry,
                lead,
            });
            return Vec::new();
        }
        // "Hymn 72," then "not 72, 73" takes 72 back and names 73.
        if let Some(at) = retracts(&tokens, number) {
            let rest = tokens.get(at).map_or("", |token| &text[token.start..]);
            if rest.is_empty() {
                return Vec::new();
            }
            return self.spot_inner(&format!("hymn {rest}"), now);
        }
        // "Hymn 72, we will" / "not sing it today": the words so far still trail off.
        if !silent && !tokens.iter().any(Token::is_number) && unfinished(&heard) {
            let kind = PendingKind::Held(number);
            self.pending = Some(PendingHymn {
                armed_at,
                snippet,
                kind,
                carry,
                lead,
            });
            return Vec::new();
        }
        // "Hymn 300," then "and 20" is 320, as in one fragment.
        if let Some((tens, and, after)) = tens_after(number, &joined) {
            let said = SongQuery::HymnNumber {
                number: number + tens,
                snippet,
            };
            return vec![if and && !refuses(&lead, after) {
                said
            } else {
                into_card(said)
            }];
        }
        let mut found = self.spot_inner(text, now);
        // "Hymn 72, and" then "73" names a second one, as "hymn 72 and 73" does.
        if linked && opens_with_bare_number(&tokens) {
            found.extend(hymn_number_at(&tokens, text).map(|(said, _)| card(said, text)));
        }
        // "verse 3" is no second number, and "Romans 8 28" is another kind of item. The same
        // number said again is no second one.
        let again = hymn_number_at(&tokens, text).is_some_and(|(said, _)| said == number);
        let bare = opens_with_bare_number(&tokens) && !opens_with_reference(text) && !again;
        let open = matches!(&self.pending, Some(PendingHymn {
            kind: PendingKind::Open(other) | PendingKind::Fixing(other) | PendingKind::Held(other),
            ..
        }) if *other != number);
        let named = tokens.windows(2).any(|pair| {
            pair[0].is_word("number") && pair[1].is_number() && pair[1].kind != Kind::Number(number)
        });
        let other = found.iter().filter_map(said).any(|said| said != number);
        let titled = found
            .iter()
            .any(|query| matches!(query, SongQuery::Title(t) if t.cued));
        let second = bare || open || named || other || titled;
        // "Hymn 72, we no" then "go sing am" says no across the break, and "we sang it last
        // week" tells of another time.
        // After a connector the joined line drops the held number ("hymn 60, um, and 63"), so
        // the connector rules above still decide it.
        let whole = silent || connector || self.joined_calls(text, &snippet, number, now);
        if whole && !refuses(&lead, &carry) && (!second || connector) {
            found.retain(|query| said(query) != Some(number));
            found.insert(0, SongQuery::HymnNumber { number, snippet });
        }
        found
    }

    /// Whether the held number and this fragment read as one fragment give it a full call.
    /// The held words come from the open sentence, or from the snippet after a long gap.
    fn joined_calls(&self, text: &str, snippet: &str, number: i32, now: Instant) -> bool {
        let mut line = with_carry(text, self.carry.before()).replace('\u{2028}', " ");
        if !line.contains(snippet) {
            // The open sentence was dropped after a long gap, so join the held words by hand.
            line = format!("{snippet} {text}");
        }
        // The comma ending this fragment holds what it names, not the number said before it.
        let line = line.trim_end_matches([',', ' ']);
        let found = SongSpotter::new().spot_inner(line, now);
        found
            .iter()
            .any(|query| matches!(query, SongQuery::HymnNumber { number: n, .. } if *n == number))
    }

    /// Numbers heard in this fragment, unless one said last could still grow.
    pub(super) fn said_numbers(
        &mut self,
        numbers: Vec<i32>,
        text: &str,
        now: Instant,
    ) -> Vec<SongQuery> {
        let snippet = snippet_window(text);
        if let [number] = numbers[..] {
            // "hymn 245, sorry" then "254": the fix comes in the next fragment. What
            // followed the number is kept, as "hymn 72, we no" may be Pidgin for won't.
            let held = if ends_on_correction(text) {
                let tokens = tokenize(text);
                let at = tokens.iter().position(|t| t.kind == Kind::Number(number));
                let after = at.map_or("", |at| &text[tokens[at].end..]);
                Some((PendingKind::Fixing(number), after.to_string()))
            } else {
                open_number(number, text).map(|words| (PendingKind::Open(number), words))
            };
            if let Some((kind, carry)) = held {
                let tokens = tokenize(text);
                let call = tokens.iter().position(|t| t.kind == Kind::Number(number));
                let put_off = matches!(kind, PendingKind::Open(_))
                    && self.refused(
                        text,
                        &tokens,
                        call.or(tokens.iter().rposition(Token::is_number)),
                    );
                let lead = if put_off {
                    PUT_OFF.to_owned()
                } else {
                    String::new()
                };
                let written = carry.starts_with('#');
                let early = (written || put_off).then(|| held_card(number, &snippet));
                self.pending = Some(PendingHymn {
                    kind,
                    armed_at: now,
                    snippet,
                    carry,
                    lead,
                });
                return early.into_iter().collect();
            }
            // "Hymn 120, uh," may get a "121", and "hymn 72 we sang last week"
            // is about another service. Both show as cards.
            let tokens = tokenize(text);
            let at = tokens.iter().rposition(Token::is_number);
            // "hymn 300 and twenty" is 320 said in two steps, as it is split in two fragments.
            let own = tokens.iter().position(|t| t.kind == Kind::Number(number));
            let (number, counts) =
                own.map_or((number, false), |at| with_and_tens(&tokens, at, number));
            // "hymn 245, sorry, 25" may be 254 cut short, so a fix with fewer digits is a card.
            let fixed = fixed_number(&tokens, number);
            let cut = fixed.is_some_and(|(_, shorter)| shorter);
            let after = at.map_or("", |at| &text[tokens[at].end..]);
            // "Hymn 120," waits like "Romans 8:28," does: the next fragment may refuse it.
            let hedged = trails_off(&tokens);
            // A fix is read for the call before the number it replaces.
            let queued = tokens.iter().position(|t| t.kind == Kind::Number(number));
            let call = fixed.map(|(first, _)| first).or(queued).or(at);
            let refused = self.refused(text, &tokens, call)
                || misheard_hymnal(&tokens, call)
                || misheard_before(&self.last_text, &tokens);
            // A fix with fewer digits stays a card, so nothing is held to queue it.
            if hedged && !cut {
                let (kind, carry) = (PendingKind::Held(number), after.to_string());
                let snippet = snippet.clone();
                let lead = self.lead_of(text, &tokens, call);
                self.pending = Some(PendingHymn {
                    kind,
                    armed_at: now,
                    snippet,
                    carry,
                    lead,
                });
            }
            if hedged || cut || refused || counts {
                return vec![SongQuery::HymnCard { number, snippet }];
            }
            return vec![SongQuery::HymnNumber { number, snippet }];
        }
        // Each of several numbers is read for its own call: "not hymn 72. Let us sing hymn 73".
        let tokens = tokenize(text);
        numbers
            .into_iter()
            .map(|number| {
                let call = tokens.iter().position(|t| t.kind == Kind::Number(number));
                let snippet = snippet.clone();
                if self.refused(text, &tokens, call) {
                    SongQuery::HymnCard { number, snippet }
                } else {
                    SongQuery::HymnNumber { number, snippet }
                }
            })
            .collect()
    }

    /// The sentence before the number at `call`, with the open sentence of the fragments
    /// before this one in front of it.
    fn lead_of(&self, text: &str, tokens: &[Token<'_>], call: Option<usize>) -> String {
        let lead = &text[..call.map_or(0, |at| tokens[at].start)];
        with_carry(lead, self.carry.before()).into_owned()
    }

    /// Whether the call round the number at `call` is no call to sing it: [`refuses`].
    fn refused(&self, text: &str, tokens: &[Token<'_>], call: Option<usize>) -> bool {
        let after = call.map_or("", |at| &text[tokens[at].end..]);
        refuses(&self.lead_of(text, tokens, call), after)
    }

    /// The fragment after an open number: "hundred and six" grows it, and
    /// anything else lets it go as it was, then is read on its own.
    pub(super) fn grow_number(
        &mut self,
        (number, armed_at): (i32, Instant),
        words: &str,
        snippet: String,
        text: &str,
        now: Instant,
    ) -> Vec<SongQuery> {
        // "Hymn number" then "2" then "1 2": 212 a digit at a time, so the 2
        // was only its first digit.
        if let Some(found) = digits_go_on(number, text, &snippet) {
            return found;
        }
        let spoken = tokenize(text);
        // "Hymn 300" then "and" then "twenty": the "and" only joins, so the hold goes on.
        let bare_and = text
            .trim()
            .trim_end_matches([',', '.'])
            .eq_ignore_ascii_case("and");
        if number % 100 == 0 && bare_and {
            // It is now open on "and", like "three hundred and", with the same limit.
            let snippet = format!("{} and", snippet.trim_end());
            let carry = words.to_string();
            let kind = PendingKind::Open(number);
            let lead = String::new();
            self.pending = Some(PendingHymn {
                armed_at,
                snippet,
                kind,
                carry,
                lead,
            });
            return Vec::new();
        }
        let joined = format!("{} {text}", words.trim_start_matches('#'));
        let joined_tokens = tokenize(&joined);
        if let Some((grown, end)) =
            hymn_number_at(&joined_tokens, &joined).filter(|&(grown, end)| {
                !words.is_empty() && grown != number && !counted(&joined_tokens, end)
            })
        {
            // "four hundred and" then "six": the grown number can still grow.
            if let Some(words) = open_number(grown, text).filter(|words| !words.is_empty()) {
                self.pending = Some(PendingHymn {
                    kind: PendingKind::Open(grown),
                    armed_at: now,
                    snippet,
                    carry: words,
                    lead: String::new(),
                });
                return Vec::new();
            }
            let after = &joined[joined_tokens[end - 1].end..];
            let said = SongQuery::HymnNumber {
                number: grown,
                snippet,
            };
            return vec![if points_back("", after, false) {
                into_card(said)
            } else {
                said
            }];
        }
        // "Hymn 300" then "and 20" is 320 as "and twenty" is, so digits and words agree.
        if let Some((tens, and, after)) = tens_after(number, text) {
            let said = SongQuery::HymnNumber {
                number: number + tens,
                snippet,
            };
            return vec![if and && !refuses("", after) {
                said
            } else {
                into_card(said)
            }];
        }
        // "Hymn 30" then "4": the ones come after the tens.
        if number % 10 == 0 && number % 100 != 10 {
            if let Some(ones) = read_pending_number(&tokenize(text), text) {
                if (1..=9).contains(&ones) {
                    return vec![SongQuery::HymnNumber {
                        number: number + ones,
                        snippet,
                    }];
                }
            }
        }
        // "four hundred and" then "please stand": the number was never finished, so nothing
        // shows for it, as when its rest doesn't come in time.
        let unfinished = ends_on(&snippet, "and");
        let found = self.with_number(number, snippet, text, now);
        // "hymn 4" then "56" may be 456 cut in two, so the 4 is only a card. So is a number
        // the next fragment refuses or puts in the past: "Hymn 300" / "we won't sing it". A
        // fragment with a number of its own speaks of that one: "last week we sang hymn 301".
        let other = tokenize(text).windows(2).any(|pair| {
            let named = pair[0].is_any(&["hymn", "number", "song"]) && pair[1].is_number();
            named && pair[1].kind != Kind::Number(number)
        });
        let split = opens_with_bare_number(&spoken) && !opens_with_reference(text)
            || !other && points_back("", text, false);
        let card = |query: SongQuery| match query {
            SongQuery::HymnNumber { number: said, .. } if split && said == number => {
                into_card(query)
            }
            other => other,
        };
        let open = |query: &SongQuery| {
            unfinished
                && matches!(query,
            SongQuery::HymnNumber { number: said, .. } | SongQuery::HymnCard { number: said, .. }
                if *said == number)
        };
        found
            .into_iter()
            .filter(|query| !open(query))
            .map(card)
            .collect()
    }

    /// The fragment after a number that ended on a correction word: a number
    /// that stands alone takes its place, anything else lets it go as it was.
    pub(super) fn after_correction(
        &mut self,
        number: i32,
        (snippet, carry): (String, String),
        text: &str,
        now: Instant,
    ) -> Vec<SongQuery> {
        match number_after_fix(&tokenize(text), text) {
            Some(fixed) => {
                let snippet = snippet_window(&format!("{snippet} {}", text.trim()));
                vec![fixed_query(fixed, Some(number), text, snippet)]
            }
            // "Hymn 72, we no" then "go sing am" says no to it.
            None if negates_after(&format!("{carry} {text}")) => self
                .with_number(number, snippet, text, now)
                .into_iter()
                .map(into_card)
                .collect(),
            None => self.with_number(number, snippet, text, now),
        }
    }

    /// The number held open, then whatever `text` says on its own.
    pub(super) fn with_number(
        &mut self,
        number: i32,
        snippet: String,
        text: &str,
        now: Instant,
    ) -> Vec<SongQuery> {
        // "hymn 2" then "Corinthians 5 17": the 2 was a book's number. A reference
        // that stands on its own ("hymn 5" then "John 3 16 says") leaves the hymn alone.
        let joined = format!("{number} {}", text.trim_start());
        if opens_with_reference(&joined) {
            return self.spot_again(text, now);
        }
        // "hymn 2" then "minutes long" counted something, so it was no hymn.
        // As in one fragment, a call word before the hymn word ("let's sing hymn 2",
        // "brothers and sisters") makes the number a call, so plurals don't count it.
        let called = snippet
            .split(|ch: char| !word_char(ch))
            .any(|word| is_any(word, CALL_WORDS));
        let count = counts_something(&tokenize(&joined), &joined, called);
        let again = |query: &SongQuery| matches!(query, SongQuery::HymnNumber { number: said, .. } if *said == number);
        let rest = self
            .spot_again(text, now)
            .into_iter()
            .filter(|query| !again(query));
        let rest: Vec<SongQuery> = rest.collect();
        // The newest sure call wins: a held number is dropped when this fragment names another,
        // unless an "and" joins them.
        let newer = rest.iter().any(|query| {
            let title = matches!(query, SongQuery::Title(title) if title.cued);
            title || matches!(query, SongQuery::HymnNumber { .. })
        }) && !opens_with_connector(&tokenize(text));
        let mut found = Vec::new();
        if !count && !opens_with_take_back(text) && !newer {
            found.push(SongQuery::HymnNumber { number, snippet });
        }
        found.extend(rest);
        found
    }
}
