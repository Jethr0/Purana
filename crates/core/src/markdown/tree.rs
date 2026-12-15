// SPDX-License-Identifier: AGPL-3.0-or-later
//! The mdast-shaped tree the body facts are read from. Crate-private.
#![allow(
    dead_code,
    reason = "filled in by the markdown tasks that read this tree"
)]

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum MdNode {
    Root,
    Text {
        value: String,
    },
    WikiLink {
        raw: String,
        embed: bool,
        target: String,
        heading: Option<String>,
        block_id: Option<String>,
        label: Option<String>,
    },
    Heading {
        depth: u8,
    },
    Link {
        url: String,
    },
    Code,
    InlineCode,
    Html,
    Definition,
    Image,
    ImageReference,
    /// Every other container node, by its mdast type name.
    Other {
        kind: String,
    },
}

/// Nodes in document order; `children[i]` lists the node indices under node `i`, and `start[i]` and
/// `end[i]` are its byte offsets.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MdTree {
    pub nodes: Vec<MdNode>,
    pub children: Vec<Vec<usize>>,
    pub start: Vec<usize>,
    pub end: Vec<usize>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tree_types_can_be_built() {
        let nodes = vec![
            MdNode::Root,
            MdNode::Text { value: "a".into() },
            MdNode::WikiLink {
                raw: "[[a]]".into(),
                embed: false,
                target: "a".into(),
                heading: None,
                block_id: None,
                label: None,
            },
            MdNode::Heading { depth: 2 },
            MdNode::Link { url: "u".into() },
            MdNode::Code,
            MdNode::InlineCode,
            MdNode::Html,
            MdNode::Definition,
            MdNode::Image,
            MdNode::ImageReference,
            MdNode::Other {
                kind: "paragraph".into(),
            },
        ];
        let n = nodes.len();
        let tree = MdTree {
            nodes,
            children: vec![Vec::new(); n],
            start: vec![0; n],
            end: vec![0; n],
        };
        assert_eq!(tree.nodes.len(), 12);
        assert_eq!(tree.children.len(), tree.start.len());
        assert_eq!(tree.end.len(), n);
    }
}
