use super::*;

#[test]
fn fts_query_adds_prefix_wildcards() {
    assert_eq!(build_song_fts_query("amazing gra"), "\"amazing\"* \"gra\"*");
}

#[test]
fn fts_query_strips_special_chars() {
    assert_eq!(build_song_fts_query("holy, holy*"), "\"holy\"* \"holy\"*");
}

#[test]
fn fts_query_quotes_every_word() {
    assert_eq!(build_song_fts_query("Jesus' NAME"), "\"Jesus'\"* \"NAME\"*");
}

#[test]
fn fts_query_empty() {
    assert_eq!(build_song_fts_query("  "), String::new());
}

#[test]
fn oh_and_o_find_each_other() {
    assert_eq!(
        build_song_fts_query("Oh come all"),
        "(\"Oh\"* OR \"o\") AND \"come\"* AND \"all\"*"
    );
    assert_eq!(build_song_fts_query("o come all"), "\"o\"* \"come\"* \"all\"*");
    for said in ["Oh, come", "O come"] {
        assert_eq!(
            build_title_phrase_query(said),
            "title : (\"o come\" OR \"oh come\")"
        );
    }
}

#[test]
fn title_phrase_query_quotes_the_words_in_the_title_column() {
    assert_eq!(
        build_title_phrase_query("To God Be The Glory!"),
        "title : \"to god be the glory\""
    );
    assert_eq!(build_title_phrase_query("\"*"), String::new());
}
