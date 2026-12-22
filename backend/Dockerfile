# Street light map backend (Go): one static binary, the HTTP API.
FROM golang:1.24-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/lights ./cmd/lights

FROM gcr.io/distroless/static-debian12
COPY --from=build /out/lights /usr/local/bin/
USER 10001:10001
EXPOSE 8000
ENTRYPOINT ["/usr/local/bin/lights"]
CMD ["serve"]
