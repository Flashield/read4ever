//! pathmap 恒等映射单测（票 13，spec《iOS移植方案》§3 D1 / §4 Phase 2 前两项）。
//! base=None：桌面恒等映射——出入参逐字节不变（恒等映射实证）；
//! base=Some：书库相对路径拼接/剥离（iOS/Android 用，桌面永不触发）。
use std::path::{Path, PathBuf};

use read4ever_lib::pathmap::{abs_from, base_from_documents, stored_from};

/// Windows 的 join 用主分隔符 `\`，与 POSIX 字面量期望不符（base=Some 的
/// 生产调用方仅 iOS/Android）；Windows 下把结果归一成 / 再比对，其余平台
/// 原样（保持逐字节比对的原本意图）
fn norm(p: String) -> String {
    if cfg!(windows) {
        p.replace('\\', "/")
    } else {
        p
    }
}

/// 桌面 base=None：任意字符串原样往返，不做任何规范化（空格、CJK、尾部斜杠、
/// 复合串、反斜杠内容都逐字节保留）
#[test]
fn identity_mapping_none_base_is_byte_exact() {
    let cases = [
        "/Users/x/书.txt",
        "simple.txt",
        "带 空格 与　全角.txt",
        "末尾斜杠/",
        "书.zip::目录/条目.txt",
        "C:\\反斜杠\\当内容.txt",
        "smb://srv/共享/书.txt",
        "",
    ];
    for p in cases {
        assert_eq!(abs_from(None, p), p, "abs_from 恒等失败: {:?}", p);
        assert_eq!(stored_from(None, p), p, "stored_from 恒等失败: {:?}", p);
    }
}

/// iOS 书库相对路径：还原 = 拼到书库根下；存储 = 剥书库根前缀。
/// 往返 stored(abs(stored)) == stored（历史/书签跨容器可回放的基础）。
#[test]
fn library_relative_paths_round_trip_under_some_base() {
    let base = Path::new("/Docs/Read4Ever");
    let cases = ["书.txt", "书库/子目录/长篇/第01回.txt"];
    for stored in cases {
        let abs = abs_from(Some(base), stored);
        assert_eq!(
            stored_from(Some(base), &abs),
            stored,
            "往返不一致: {:?}",
            stored
        );
    }
}

/// 还原把相对存储路径拼在书库根下（期望值是手工写出的字面量，非重算）
#[test]
fn abs_from_joins_relative_under_library_root() {
    let base = Path::new("/Docs/Read4Ever");
    assert_eq!(norm(abs_from(Some(base), "书.txt")), "/Docs/Read4Ever/书.txt");
    assert_eq!(
        norm(abs_from(Some(base), "书库/子/书.txt")),
        "/Docs/Read4Ever/书库/子/书.txt"
    );
}

/// 存储化剥掉书库根前缀得到相对路径（字面量期望）
#[test]
fn stored_from_strips_library_root_prefix() {
    let base = Path::new("/Docs/Read4Ever");
    assert_eq!(
        stored_from(Some(base), "/Docs/Read4Ever/书.txt"),
        "书.txt"
    );
    assert_eq!(
        stored_from(Some(base), "/Docs/Read4Ever/书库/子/书.txt"),
        "书库/子/书.txt"
    );
}

/// 原地文件（书库外的绝对路径）两个方向都原样保留，不强行相对化（D1）
#[test]
fn in_place_absolute_paths_pass_through_under_some_base() {
    let base = Path::new("/Docs/Read4Ever");
    let abs = "/var/mobile/Containers/Inbox/外来书.txt";
    assert_eq!(abs_from(Some(base), abs), abs);
    assert_eq!(stored_from(Some(base), abs), abs);
}

/// smb:// 远程路径是标识符不是文件系统路径，书库映射不得碰它
#[test]
fn smb_paths_pass_through_under_some_base() {
    let base = Path::new("/Docs/Read4Ever");
    let smb = "smb://srv/共享/书.zip";
    assert_eq!(abs_from(Some(base), smb), smb);
    assert_eq!(stored_from(Some(base), smb), smb);
}

/// 已经是相对路径的存储串再存储化一次不变（幂等；strip_prefix 失败原样返回）
#[test]
fn stored_from_is_idempotent_for_relative_input() {
    let base = Path::new("/Docs/Read4Ever");
    assert_eq!(stored_from(Some(base), "书库/书.txt"), "书库/书.txt");
}

/// 书库根令牌「.」（票 14）：get_library_dir 在移动端返回 "." 作为书库根本身的
/// 存储令牌（folder 侧栏以此为根；"." 非空，不触发前端 falsy「未选择」分支）。
/// abs_in(".") = base.join(".") —— read_dir 可直接读；桌面 get_library_dir
/// 返回空串（前端 isMobile 门控，不会把空串喂给本层）
#[test]
fn library_root_token_dot_resolves_to_base_dir() {
    let base = Path::new("/Docs/Read4Ever");
    assert_eq!(norm(abs_from(Some(base), ".")), "/Docs/Read4Ever/.");
}

/// mobile_base 的纯函数核：Documents/ 下取书库根 Read4Ever；无 Documents 则 None
#[test]
fn base_from_documents_joins_read4ever_or_none() {
    assert_eq!(
        base_from_documents(Some(Path::new("/Docs"))),
        Some(PathBuf::from("/Docs/Read4Ever"))
    );
    assert_eq!(base_from_documents(None), None);
}
