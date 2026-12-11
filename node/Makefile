VERSION ?= 0.1.0

.PHONY: build test vet clean
build:
	VERSION=$(VERSION) ./build.sh

test:
	CGO_ENABLED=0 go test ./...

vet:
	go vet ./...

clean:
	rm -rf dist
