//! Reads chapters, verses and the talk around them out of a fragment of the sermon.
//!
//! The words an item stands in decide as much as the numbers do, so most of the files here read
//! talk: whether the item is called for now, put off, taken back or put right. The rest of the
//! crate uses the names re-exported below.

mod address;
mod after_item;
mod before_item;
mod carry;
mod clauses;
mod corrections;
mod fixes;
mod gaps;
mod holds;
mod later;
mod leads;
mod not_verses;
mod numbers;
mod ordinals;
mod put_offs;
mod ranges;
mod refusals;
mod room;
mod tokens;

pub(super) use address::{
    chapter_word, parse_address, parse_book_tail, parse_book_tail_doubt, parse_tail,
    verse_after_pause, verse_word, Address, Also, Talk,
};
pub(crate) use after_item::{negates_after, negates_verse_after};
pub(crate) use before_item::{
    asks_about, leaves_for_now, lists_what_is_done, loved_before, negated, negated_clause,
    order_after_comma, told_to_others,
};
pub(crate) use carry::{with_carry, Carry};
pub(super) use clauses::CALL_VERBS;
pub(crate) use clauses::{clause, clause_words};
#[cfg(test)]
pub(crate) use corrections::marker_texts;
pub(super) use corrections::{after_correction, correction_len};
pub(crate) use corrections::{
    correction_phrase_len, ends_on_correction, ends_on_fixed_number, ends_on_marker_after_number,
    fix_number, marker_run, marker_run_with, only_number, Bare, CORRECTION_WORDS,
};
pub(crate) use gaps::{explained_gap, opens_with_connector, GAP_WORDS, HEDGES};
pub(super) use gaps::{unexplained_gap, Between};
pub(crate) use holds::{
    after_hold, ends_on, lapsed, opens_with_number, trails_off, unfinished, verse_lapsed, Held,
    HOLD_LATE, HOLD_WINDOW,
};
pub(super) use holds::{ends_clause_after, only_trailing_words};
pub(crate) use later::{announces_later, defers, opens_after_event, opens_deferred, past, timed};
pub(super) use leads::verse_said_on;
pub(super) use not_verses::{
    bare_pair, clock_like, counts_plural, plural_after_number, reads_as_time, says_its, skip_its,
    verse_talk,
};
pub use numbers::parse_spoken_number;
pub(super) use numbers::{chapter_before, verse_before};
pub(crate) use numbers::{
    chapter_ordinal, consume_number_at, grouped_hundreds, number_prefix, ordinal, verse_prefix,
};
pub(super) use ordinals::tokenize_in_order;
pub(crate) use put_offs::{later_other_talk, puts_off, PutOff};
pub(super) use ranges::{bare_verse, range_lead};
#[cfg(test)]
pub(crate) use refusals::refusal_texts;
pub(super) use refusals::{after_refusal, refused_number};
pub(crate) use refusals::{
    cancels, ends_on_refusal, is_refusal_words, leads_refusal, refusal_head, refusal_phrase_len,
    take_back_phrase_len,
};
pub(crate) use room::{addressing, ADDRESS_WORDS};
pub(super) use tokens::pause;
pub(crate) use tokens::{among, lowered, tokenize, without_fillers, Kind, Token};

#[cfg(test)]
mod tests;
