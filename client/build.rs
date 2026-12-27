fn main() {
    println!("cargo:rerun-if-changed=assets/windows/reva-client.rc");
    println!("cargo:rerun-if-changed=assets/windows/reva-client.ico");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        embed_resource::compile("assets/windows/reva-client.rc", embed_resource::NONE)
            .manifest_optional()
            .expect("failed to compile Windows resources");
    }
}
