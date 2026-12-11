class Lares < Formula
  desc "Lares multi-machine agent control plane node CLI"
  homepage "https://github.com/yeisme/lares"
  version "0.1.0"
  license "MIT"

  on_macos do
    on_arm do
      url "https://github.com/yeisme/lares/releases/download/v#{version}/lares-node-darwin-arm64.tar.gz"
      sha256 "REPLACE_WITH_SHA256_DARWIN_ARM64"
    end
    on_intel do
      url "https://github.com/yeisme/lares/releases/download/v#{version}/lares-node-darwin-amd64.tar.gz"
      sha256 "REPLACE_WITH_SHA256_DARWIN_AMD64"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/yeisme/lares/releases/download/v#{version}/lares-node-linux-arm64.tar.gz"
      sha256 "REPLACE_WITH_SHA256_LINUX_ARM64"
    end
    on_intel do
      url "https://github.com/yeisme/lares/releases/download/v#{version}/lares-node-linux-amd64.tar.gz"
      sha256 "REPLACE_WITH_SHA256_LINUX_AMD64"
    end
  end

  def install
    os = OS.mac? ? "darwin" : "linux"
    arch = Hardware::CPU.arm? ? "arm64" : "amd64"
    bin.install "lares-node-#{os}-#{arch}" => "lares-node"
  end

  test do
    output = shell_output("#{bin}/lares-node version")
    assert_match version.to_s, output
    assert_match "lares.node.v1", output
  end
end
